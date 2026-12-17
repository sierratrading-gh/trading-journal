// TradingJournalEnforcer.cpp
//
// SierraChart ACSIL study that ENFORCES the Trading Journal's discipline rules:
//
//   1. Connects to the journal over a WebSocket (default
//      ws://localhost:3001/api/cockpit/enforcement/ws) and receives the
//      enforcement config: a snapshot on connect, an immediate push whenever it
//      changes (a cooldown starting, a trade closing), and a ~15s heartbeat. It
//      caches the latest config and enforces locally in real time.
//   2. While ANY cooldown is running (config `cooldownEndsAtUtc` — the manual timer
//      you start in the app, or the automatic post-close cooldown) AND this chart
//      holds no open position -> engages Trade >> Trading Locked (blocks ALL new
//      order entry platform-wide) so no fresh position can be opened. It stays
//      UNLOCKED while a position is still open (so you can manage/close it), then
//      locks on the first update after it goes flat, and unlocks the moment the
//      cooldown ends.
//   3. Daily stop hit (config `lockedOut`) -> flatten + cancel this chart, and
//      keep it flat if the trader re-enters. NO platform lock — your OTHER
//      accounts stay fully tradable for the day.
//   4. Per-open-position risk cap (config `maxOpenPositionRiskUsd`): if the open
//      position's unrealized loss exceeds the cap -> flatten + cancel. The loss is
//      priced by this study in account currency from tick size and currency value
//      per tick — NOT taken from pos.OpenProfitLoss, which did not come back in
//      dollars (see the risk block for the NQ case that exposed it).
//   5. Max-contracts cap (config `maxContracts`): a hard position-size limit. If
//      the open position exceeds it -> flatten + cancel. A fixed user-set number,
//      not a computed prop-rule value.
//   6. Draws its status on the chart via SCGraphics (`sc.Graphics`, top-left):
//      armed state, config age, cooldown countdown, and the last actions taken.
//
// SAFETY MODEL
//   - The study acts ONLY while the app's "Arm enforcement" setting is on
//     (config `enabled`) — there is no separate study-side arm switch.
//   - Fail-open: if the WebSocket is down or no message has arrived for ~45s the
//     config is treated as stale — the study stops acting and says so on the
//     chart. It never fails "locked".
//   - Muted accounts (journal setting) are exempt.
//   - The platform lock is cooldown-only and engages only when flat: Trading
//     Locked blocks order entry (including closing orders), so we never lock
//     while a position is open. Daily-stop lockouts flatten but never lock.
//   - Order actions always go to the trade service (sc.SendOrdersToTradeService =
//     1), which honours Trade >> Trade Simulation Mode itself. Setting it to 0
//     routes to the chart's internal BACK-TEST order engine, which has no trade
//     accounts — so the account-scoped flatten silently had nothing to act on.
//   - On-chart status text (`sc.p_GDIFunction` callback using `sc.Graphics`)
//     requires sc.FreeDLL = 0, or the draw function is never called (the
//     study's status block would silently never appear).
//   - Requires Trade >> Auto Trading Enabled (Global AND Chart). If disabled, the
//     study can't act — the chart text warns loudly.
//
// SCOPE: everything is CHART-SCOPED. The study reads this chart's position
// (sc.GetTradePosition) and acts with this chart's flatten
// (sc.FlattenAndCancelAllOrders) — both resolve to the chart's own symbol and
// trade account, so no account is ever addressed by name. Addressing by name is
// what kept silently failing: the by-name flatten reported success while acting
// on a different side of the account than the one holding the position.
// Consequence: apply the study to one chart of EACH instrument AND each account
// you want enforced. A breach on an instrument with no enforcer chart is not
// seen, and a flatten no longer reaches your other symbols.
// Account identifiers are still used to pick WHICH limits apply (matched against
// sc.SelectedTradeAccount); no match falls back to the strictest position caps
// you have configured, so an unrecognised account is capped rather than
// unlimited. The daily stop is the exception — it needs a name match, since
// firing it off the fallback would flatten this chart because some OTHER account
// hit its stop.
//
// Build: see README.md next to this file (SierraChart remote build — no local
// toolchain needed).

// Header order matters: windows.h + winhttp.h BEFORE sierrachart.h.
#include <windows.h>

#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601 // Windows 7+: required for the WinHTTP WebSocket API
#endif

#include <winhttp.h>

#include <string>
#include <vector>
#include <atomic>
#include <thread>
#include <mutex>
#include <chrono>
#include <cstdio>

#include "sierrachart.h" // LAST, after all system/standard headers

#pragma comment(lib, "winhttp.lib") // Link WinHTTP for the WebSocket client

SCDLLName("Trading Journal Enforcer")

// ===========================================================================
// WebSocket client (WinHTTP, background thread) — receives config pushes.
//
// Ported from a proven SierraChart WSS study and adapted to also allow ws://
// for same-machine localhost (the journal API is plain http/ws on localhost).
// Receive-only: the study never sends. All WinHTTP work (handshake + receive
// loop) runs on m_thread; the chart thread only calls Connect/Disconnect/
// HasNewData/GetMessages/FlushPendingLogs. m_mutex guards the shared vectors;
// status flags are atomics. The worker never calls sc.* — it queues diagnostics
// that the chart thread drains via FlushPendingLogs().
// ===========================================================================
// Tidy the URL input before it is parsed. Chartbooks persist study inputs, so
// stray whitespace or a trailing slash survives a round trip — and either one
// yields a path the server won't upgrade.
static std::string NormalizeWsUrl(const std::string& url)
{
  const size_t first = url.find_first_not_of(" \t\r\n");
  if (first == std::string::npos)
    return "";
  const size_t last = url.find_last_not_of(" \t\r\n");

  std::string out = url.substr(first, last - first + 1);
  while (out.size() > 1 && out[out.size() - 1] == '/')
    out.erase(out.size() - 1);
  return out;
}

class WebSocketClient
{
private:
  std::string m_url;
  SCStudyInterfaceRef m_sc;
  std::atomic<bool> m_debug; // read by the worker, toggled from the chart thread
  std::atomic<bool> m_connected{false};
  std::atomic<bool> m_connecting{false};
  std::atomic<bool> m_shouldRun{false};
  std::atomic<bool> m_hasNewData{false};
  std::thread m_thread;
  std::chrono::steady_clock::time_point m_lastAttemptTime{}; // chart thread only

  std::atomic<HINTERNET> m_hSession{NULL};
  std::atomic<HINTERNET> m_hConnect{NULL};
  std::atomic<HINTERNET> m_hRequest{NULL};
  std::atomic<HINTERNET> m_hWebSocket{NULL};

  mutable std::mutex m_mutex; // guards m_messages, m_lastError, m_pendingLogs
  std::vector<std::string> m_messages;
  std::string m_lastError;
  std::vector<std::string> m_pendingLogs;
  std::string m_fragmentBuffer; // worker thread only

public:
  WebSocketClient(const std::string& url, SCStudyInterfaceRef sc, bool debugMode)
    : m_url(NormalizeWsUrl(url)), m_sc(sc), m_debug(debugMode)
  {
  }

  // The URL actually in use (post-normalization). Lets the chart thread notice
  // an edited input and rebuild the client, which is otherwise created once.
  const std::string& Url() const {
    return m_url;
  }

  // The client outlives any single study call, so the diagnostics input has to
  // be pushed in to take effect without re-adding the study.
  void SetDebug(bool debugMode) {
    m_debug = debugMode;
  }

  ~WebSocketClient() {
    Disconnect();
  }

  // Begin connecting on the background thread and return immediately. Safe to
  // call every study update — reattempts are rate limited to once per 5s.
  bool Connect()
  {
    if (m_connected || m_connecting)
      return true;

    const auto now = std::chrono::steady_clock::now();
    if (m_lastAttemptTime.time_since_epoch().count() != 0 &&
        now - m_lastAttemptTime < std::chrono::seconds(5))
      return false;
    m_lastAttemptTime = now;

    if (m_thread.joinable())
      m_thread.join(); // previous worker has already exited; returns at once
    CloseHandles();

    m_shouldRun = true;
    m_connecting = true;
    m_thread = std::thread(&WebSocketClient::WorkerThread, this);
    return true;
  }

  void Disconnect()
  {
    m_shouldRun = false;
    HINTERNET hWebSocket = m_hWebSocket;
    if (hWebSocket)
      WinHttpWebSocketShutdown(hWebSocket, WINHTTP_WEB_SOCKET_SUCCESS_CLOSE_STATUS, NULL, 0);
    if (m_thread.joinable())
      m_thread.join();
    CloseHandles();
    m_connected = false;
    m_connecting = false;
  }

  bool IsConnected() const {
    return m_connected;
  }
  bool IsConnecting() const {
    return m_connecting;
  }

  // True (and resets) when at least one new message arrived since last checked.
  bool HasNewData() {
    return m_hasNewData.exchange(false);
  }

  // Drain and return all buffered messages (clears the buffer).
  std::vector<std::string> DrainMessages()
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    std::vector<std::string> out;
    out.swap(m_messages);
    return out;
  }

  // Drain worker diagnostics into the Message Log. Chart thread only.
  void FlushPendingLogs()
  {
    std::vector<std::string> logs;
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      logs.swap(m_pendingLogs);
    }
    for (const auto& logLine : logs)
      m_sc.AddMessageToLog(logLine.c_str(), 0);
  }

private:
  void AddMessage(const std::string& message)
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      m_messages.push_back(message);
      if (m_messages.size() > 100)
        m_messages.erase(m_messages.begin());
    }
    m_hasNewData = true;
  }

  void QueueLog(const std::string& message)
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_pendingLogs.push_back(message);
    if (m_pendingLogs.size() > 200)
      m_pendingLogs.erase(m_pendingLogs.begin());
  }

  void CloseHandles()
  {
    HINTERNET handle = m_hWebSocket.exchange(NULL);
    if (handle) WinHttpCloseHandle(handle);
    handle = m_hRequest.exchange(NULL);
    if (handle) WinHttpCloseHandle(handle);
    handle = m_hConnect.exchange(NULL);
    if (handle) WinHttpCloseHandle(handle);
    handle = m_hSession.exchange(NULL);
    if (handle) WinHttpCloseHandle(handle);
  }

  void WorkerThread()
  {
    const bool ok = PerformBlockingConnection();
    m_connected = ok;
    m_connecting = false;
    if (ok && m_shouldRun)
      ReceiveLoop();
    m_connected = false;
  }

  // Forward JSON payloads to the data queue; surface errors/warnings as logs.
  void HandleWebSocketMessage(const std::string& message)
  {
    // Only '{' — the config payload is always a JSON object, while every worker
    // diagnostic below is bracket-prefixed ("[Worker]", "[Error]"). Accepting
    // '[' here routed those diagnostics into the config queue, where they
    // surfaced as bogus "config parse failed" entries and hid the real error.
    if (!message.empty() && message[0] == '{')
    {
      AddMessage(message);
      return;
    }
    if (m_debug || message.rfind("[Error", 0) == 0 || message.rfind("[Warning", 0) == 0)
      QueueLog(message);
  }

  void ParseURL(const std::string& url, std::string& protocol, std::string& host,
                std::string& port, std::string& path)
  {
    size_t protocolEnd = url.find("://");
    if (protocolEnd != std::string::npos)
    {
      protocol = url.substr(0, protocolEnd);
      protocolEnd += 3;
    }
    else
      protocolEnd = 0;

    size_t hostEnd = url.find("/", protocolEnd);
    if (hostEnd == std::string::npos)
      hostEnd = url.length();

    std::string hostAndPort = url.substr(protocolEnd, hostEnd - protocolEnd);
    size_t portStart = hostAndPort.find(":");
    if (portStart != std::string::npos)
    {
      host = hostAndPort.substr(0, portStart);
      port = hostAndPort.substr(portStart + 1);
    }
    else
    {
      host = hostAndPort;
      port = "";
    }
    path = (hostEnd < url.length()) ? url.substr(hostEnd) : "/";
  }

  void ReceiveLoop()
  {
    HandleWebSocketMessage("[Worker] Entering receive loop.");
    std::vector<char> receiveBuffer;

    while (m_shouldRun)
    {
      receiveBuffer.resize(65536);
      DWORD dwBytesRead = 0;
      DWORD dwBufferType = 0;

      DWORD dwError = WinHttpWebSocketReceive(
                        m_hWebSocket, receiveBuffer.data(), static_cast<DWORD>(receiveBuffer.size()),
                        &dwBytesRead, reinterpret_cast<WINHTTP_WEB_SOCKET_BUFFER_TYPE*>(&dwBufferType));

      if (dwError == ERROR_WINHTTP_TIMEOUT)
        continue; // idle socket; loop rechecks m_shouldRun so Disconnect stays bounded

      if (dwError != ERROR_SUCCESS)
      {
        char errMsg[512];
        GetWinHttpErrorMessage(dwError, errMsg, sizeof(errMsg));
        char logBuf[1024];
        // [Error]-prefixed so it logs even with diagnostics off: losing the
        // socket means the config goes stale and enforcement stops acting.
        _snprintf_s(logBuf, sizeof(logBuf), _TRUNCATE,
                    "[Error][Worker] WinHttpWebSocketReceive failed: %s", errMsg);
        HandleWebSocketMessage(logBuf);
        break;
      }

      receiveBuffer.resize(dwBytesRead);
      switch (dwBufferType)
      {
      case WINHTTP_WEB_SOCKET_UTF8_FRAGMENT_BUFFER_TYPE:
        m_fragmentBuffer.append(receiveBuffer.begin(), receiveBuffer.end());
        break;
      case WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE:
        if (!m_fragmentBuffer.empty())
        {
          m_fragmentBuffer.append(receiveBuffer.begin(), receiveBuffer.end());
          HandleWebSocketMessage(m_fragmentBuffer);
          m_fragmentBuffer.clear();
        }
        else
          HandleWebSocketMessage(std::string(receiveBuffer.begin(), receiveBuffer.end()));
        break;
      case WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE:
        HandleWebSocketMessage("[Warning][Worker] CLOSE frame received. Exiting.");
        m_shouldRun = false;
        break;
      default:
        break; // binary/other: ignore
      }
    }

    // Handles are closed by the chart thread (CloseHandles after join), so
    // there is a single owner and no double close.
    HandleWebSocketMessage("[Worker] Receive loop exited.");
  }

  void GetWinHttpErrorMessage(DWORD errorCode, char* buffer, size_t bufferSize)
  {
    _snprintf_s(buffer, bufferSize, _TRUNCATE, "(Unknown WinHTTP Error: %lu)", errorCode);
    DWORD flags = FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_HMODULE |
                  FORMAT_MESSAGE_IGNORE_INSERTS;
    HMODULE module = GetModuleHandleA("winhttp.dll");
    if (!module) module = GetModuleHandleA(NULL);
    char* msgBuff = nullptr;
    DWORD buffLen = FormatMessageA(flags, module, errorCode,
                                   MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT), (LPSTR)&msgBuff, 0, NULL);
    if (buffLen > 0 && msgBuff)
    {
      _snprintf_s(buffer, bufferSize, _TRUNCATE, "%s", msgBuff);
      LocalFree(msgBuff);
    }
  }

  std::string FormatWinHttpError(DWORD errorCode)
  {
    char buffer[512];
    GetWinHttpErrorMessage(errorCode, buffer, sizeof(buffer));
    return std::string(buffer);
  }

  // Blocking handshake on the worker thread. Supports ws:// (plain) and wss://
  // (TLS) — the journal runs plain ws on localhost.
  bool PerformBlockingConnection()
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      m_lastError.clear();
    }
    HandleWebSocketMessage("[Worker] Starting WinHTTP WebSocket connection...");

    std::string protocol, host, port, path;
    ParseURL(m_url, protocol, host, port, path); // WinHttpCrackUrl doesn't do ws/wss

    const bool secure = (protocol == "wss");
    if (protocol != "ws" && protocol != "wss")
      return Fail("URL must start with ws:// or wss:// — got: " + m_url);

    int nPort = port.empty() ? (secure ? 443 : 80) : std::atoi(port.c_str());
    std::wstring hostW(host.begin(), host.end());
    std::wstring pathW(path.begin(), path.end());

    m_hSession = WinHttpOpen(L"Trading Journal Enforcer/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                             WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!m_hSession)
      return Fail("WinHttpOpen");

    // Bound every network wait. The receive timeout must exceed the server's
    // ~15s heartbeat: WinHTTP aborts a WebSocket handle whose receive times out,
    // so a shorter timeout tears down an otherwise healthy idle socket every
    // cycle. 40s still trips before the 45s staleness window if the peer dies,
    // and Disconnect() unblocks a pending receive via WinHttpWebSocketShutdown
    // rather than relying on this timeout to expire.
    WinHttpSetTimeouts(m_hSession, 10000, 10000, 15000, 40000);

    m_hConnect = WinHttpConnect(m_hSession, hostW.c_str(), static_cast<INTERNET_PORT>(nPort), 0);
    if (!m_hConnect)
      return Fail("WinHttpConnect");

    m_hRequest = WinHttpOpenRequest(m_hConnect, L"GET", pathW.c_str(), NULL,
                                    WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0);
    if (!m_hRequest)
      return Fail("WinHttpOpenRequest");

    if (!WinHttpSetOption(m_hRequest, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, NULL, 0))
      return Fail(std::string("WinHttpSetOption (WebSocket Upgrade): ") +
                  FormatWinHttpError(::GetLastError()));

    if (!WinHttpSendRequest(m_hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                            WINHTTP_NO_REQUEST_DATA, 0, 0, 0))
      return Fail(std::string("WinHttpSendRequest: ") + FormatWinHttpError(::GetLastError()));

    if (!WinHttpReceiveResponse(m_hRequest, NULL))
      return Fail(std::string("WinHttpReceiveResponse: ") + FormatWinHttpError(::GetLastError()));

    DWORD dwStatusCode = 0, dwSize = sizeof(dwStatusCode);
    WinHttpQueryHeaders(m_hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &dwStatusCode, &dwSize, WINHTTP_NO_HEADER_INDEX);
    if (dwStatusCode != 101)
      return Fail("WebSocket upgrade failed. Server returned HTTP status " +
                  std::to_string(dwStatusCode));

    m_hWebSocket = WinHttpWebSocketCompleteUpgrade(m_hRequest, NULL);
    if (m_hWebSocket == NULL)
      return Fail(std::string("WinHttpWebSocketCompleteUpgrade: ") +
                  FormatWinHttpError(::GetLastError()));

    // The request handle is now owned by the WebSocket handle; NULL ours so we
    // don't close it twice.
    WinHttpCloseHandle(m_hRequest.exchange(NULL));
    HandleWebSocketMessage("[Worker] WebSocket connection established.");
    return true;
  }

  bool Fail(const std::string& msg)
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      m_lastError = msg;
    }
    HandleWebSocketMessage(std::string("[Error][Worker] ") + msg);
    return false;
  }
};

// ---------------------------------------------------------------------------
// Config model (parsed from the journal's JSON) + persistent state
// ---------------------------------------------------------------------------

const int MAX_ACCOUNTS = 64;
const int MAX_EVENTS = 6; // ring buffer of actions shown on the chart
const ULONGLONG EVENT_MAX_AGE_MS = 15ULL * 60 * 1000; // hide on-chart events older than this

// Config is "stale" (fail-open, stop acting) if the WebSocket is down or no
// message has arrived in this long. The server heartbeats every ~15s, so 45s is
// three missed heartbeats.
const int WS_STALE_SECONDS = 45;

struct s_EnforcedAccount
{
  char Identifier[64];
  double DailyMaxLossUsd;        // < 0 => none
  double MaxOpenPositionRiskUsd; // <= 0 => none (0 is settable and means "no cap")
  double MaxContracts;           // < 1 => none (whole-contract position-size cap)
  int LockedOut;                 // 0/1
  int Muted;                     // 0/1
};

struct s_EventLogEntry
{
  char Text[128];
  ULONGLONG Tick;
};

struct s_EnforcerState
{
  // --- last good config ---
  int HaveConfig;
  int Enabled;                 // app-side master switch
  int PollSeconds;
  int CooldownSecondsLeftAtReceipt; // endsAtUtc - generatedAtUtc; <= 0 => none
  char CooldownReason[32];          // config `cooldownReason` code; "" => none/unknown
  int AccountCount;
  s_EnforcedAccount Accounts[MAX_ACCOUNTS];

  // --- runtime ---
  ULONGLONG ConfigReceivedTick; // GetTickCount64 at last message (monotonic clock)
  ULONGLONG LastPositionDumpTick; // throttles the per-account diagnostic dump
  ULONGLONG LastFlattenTick;    // rate-limit; chart-scoped, like the flatten itself
  int WeOwnTradingLock;  // we are holding the lock ON for a cooldown
  int LockPreexisting;   // ...and Trading Locked was ALREADY on when we took it,
  // so releasing must leave it on (it is the trader's, not ours)
  int LastFlattenResult;

  // Edge detection for the armed/connected audit lines: +1/-1 once known, 0 =
  // not yet evaluated (memset state), which forces the first state to be logged.
  int PrevArmed;
  int PrevConnected;

  s_EventLogEntry Events[MAX_EVENTS];
  int EventHead;
};

// ---------------------------------------------------------------------------
// Minimal JSON helpers for the journal's fixed, flat schema. Tolerant of key
// order and whitespace-free NestJS output; NOT a general JSON parser.
// ---------------------------------------------------------------------------

// Find `"key":` inside [json, jsonEnd) and return a pointer just past the colon, or NULL.
static const char* FindJSONKey(const char* json, const char* jsonEnd, const char* key)
{
  SCString needle;
  needle.Format("\"%s\":", key);
  const size_t needleLen = strlen(needle.GetChars());
  for (const char* p = json; p + needleLen <= jsonEnd; ++p)
  {
    if (memcmp(p, needle.GetChars(), needleLen) == 0)
      return p + needleLen;
  }
  return NULL;
}

// Parse a JSON bool at `p` ("true"/"false"). Returns 0/1, or `fallback` on junk.
static int JSONBoolAt(const char* p, int fallback)
{
  if (p == NULL)
    return fallback;
  while (*p == ' ')
    ++p;
  if (strncmp(p, "true", 4) == 0)
    return 1;
  if (strncmp(p, "false", 5) == 0)
    return 0;
  return fallback;
}

// Parse a JSON number-or-null at `p`. Returns `nullValue` for null/junk.
static double JSONNumberAt(const char* p, double nullValue)
{
  if (p == NULL)
    return nullValue;
  while (*p == ' ')
    ++p;
  if (strncmp(p, "null", 4) == 0)
    return nullValue;
  char* end = NULL;
  const double v = strtod(p, &end);
  if (end == p)
    return nullValue;
  return v;
}

// Copy a JSON string value at `p` (expects opening quote) into out (NUL-terminated).
static int JSONStringAt(const char* p, char* out, int outSize)
{
  if (p == NULL)
    return 0;
  while (*p == ' ')
    ++p;
  if (*p != '"')
    return 0;
  ++p;
  int i = 0;
  while (*p != '\0' && *p != '"' && i < outSize - 1)
    out[i++] = *p++;
  out[i] = '\0';
  return *p == '"';
}

// Seconds since 2000-01-01 for a compact ISO-8601 UTC string ("2026-07-18T11:35:40.300Z").
// Only ever used for DIFFERENCES between two instants in the same config payload,
// so no absolute-epoch or timezone correctness is required beyond the civil math.
static long long ISOToSeconds(const char* iso)
{
  int y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0;
  if (sscanf(iso, "%4d-%2d-%2dT%2d:%2d:%2d", &y, &mo, &d, &h, &mi, &s) != 6)
    return -1;
  // Howard Hinnant's days_from_civil (public domain).
  const int yy = y - (mo <= 2 ? 1 : 0);
  const int era = (yy >= 0 ? yy : yy - 399) / 400;
  const unsigned yoe = (unsigned)(yy - era * 400);
  const unsigned doy = (unsigned)((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1);
  const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  const long long days = (long long)era * 146097 + (long long)doe -
                         730425; // days since 2000-01-01
  return days * 86400 + h * 3600 + mi * 60 + s;
}

// Parse the enforcement config JSON into `state`. Returns 1 on success.
static int ParseEnforcementConfig(const SCString& body, s_EnforcerState& state)
{
  const char* json = body.GetChars();
  const char* jsonEnd = json + body.GetLength();
  if (json == NULL || FindJSONKey(json, jsonEnd, "enabled") == NULL)
    return 0;

  state.Enabled = JSONBoolAt(FindJSONKey(json, jsonEnd, "enabled"), 0);
  state.PollSeconds = (int)JSONNumberAt(FindJSONKey(json, jsonEnd, "pollSeconds"), 60);
  if (state.PollSeconds < 15)
    state.PollSeconds = 15;

  // Cooldown remaining at receipt = cooldownEndsAtUtc - generatedAtUtc (both in
  // this payload) — counted down locally afterwards, so no wall-clock is needed.
  //
  // cooldownEndsAtUtc is the END OF WHATEVER COOLDOWN IS ON THE CLOCK: the manually
  // started timer OR the automatic post-close window the Cockpit shows after a
  // trade closes. Reading manualCooldown instead (as this did) meant the automatic
  // window — by far the more common one, since it starts by itself after every
  // close — never reached the study and never engaged the lock. The manualCooldown
  // fallback below keeps a new study working against an older server.
  state.CooldownSecondsLeftAtReceipt = 0;
  char endsIso[40] = "", genIso[40] = "";
  int haveEnds = JSONStringAt(FindJSONKey(json, jsonEnd, "cooldownEndsAtUtc"), endsIso,
                              sizeof(endsIso)); // 0 for a null value too
  if (!haveEnds)
  {
    const char* cooldownAt = FindJSONKey(json, jsonEnd, "manualCooldown");
    if (cooldownAt != NULL && strncmp(cooldownAt, "null", 4) != 0)
    {
      // endsAtUtc appears only inside manualCooldown, so search from there.
      haveEnds = JSONStringAt(FindJSONKey(cooldownAt, jsonEnd, "endsAtUtc"), endsIso,
                              sizeof(endsIso));
    }
  }
  // generatedAtUtc is top level.
  if (haveEnds && JSONStringAt(FindJSONKey(json, jsonEnd, "generatedAtUtc"), genIso, sizeof(genIso)))
  {
    const long long ends = ISOToSeconds(endsIso);
    const long long gen = ISOToSeconds(genIso);
    if (ends > 0 && gen > 0 && ends > gen)
      state.CooldownSecondsLeftAtReceipt = (int)(ends - gen);
  }

  // WHY the cooldown is running (`post_close`, `manual_break`, or a tilt-alert type).
  // A locked platform with no stated cause is the thing traders fight; the reason
  // rides along with the countdown so the chart can say it.
  state.CooldownReason[0] = '\0';
  if (state.CooldownSecondsLeftAtReceipt > 0)
    JSONStringAt(FindJSONKey(json, jsonEnd, "cooldownReason"), state.CooldownReason,
                 sizeof(state.CooldownReason));

  // Accounts array: walk each flat {...} object.
  state.AccountCount = 0;
  const char* arr = FindJSONKey(json, jsonEnd, "accounts");
  if (arr != NULL)
  {
    const char* p = arr;
    while (p < jsonEnd && *p != '[' )
      ++p;
    while (p < jsonEnd && state.AccountCount < MAX_ACCOUNTS)
    {
      while (p < jsonEnd && *p != '{' && *p != ']')
        ++p;
      if (p >= jsonEnd || *p == ']')
        break;
      const char* objStart = p;
      while (p < jsonEnd && *p != '}')
        ++p;
      const char* objEnd = p;

      s_EnforcedAccount& a = state.Accounts[state.AccountCount];
      memset(&a, 0, sizeof(a));
      if (JSONStringAt(FindJSONKey(objStart, objEnd, "identifier"), a.Identifier,
                       sizeof(a.Identifier)))
      {
        a.DailyMaxLossUsd = JSONNumberAt(FindJSONKey(objStart, objEnd, "dailyMaxLossUsd"), -1.0);
        a.MaxOpenPositionRiskUsd =
          JSONNumberAt(FindJSONKey(objStart, objEnd, "maxOpenPositionRiskUsd"), -1.0);
        a.MaxContracts = JSONNumberAt(FindJSONKey(objStart, objEnd, "maxContracts"), -1.0);
        a.LockedOut = JSONBoolAt(FindJSONKey(objStart, objEnd, "lockedOut"), 0);
        a.Muted = JSONBoolAt(FindJSONKey(objStart, objEnd, "muted"), 0);
        state.AccountCount++;
      }
      if (p < jsonEnd)
        ++p; // past '}'
    }
  }

  state.HaveConfig = 1;
  return 1;
}

// ---------------------------------------------------------------------------
// Picking which configured account's limits apply to THIS chart
//
// Acting is chart-scoped (see the enforcement block), so a name is never needed
// to flatten. It is still needed to pick the right LIMITS, and to know whether
// the account in front of us is the one that hit its daily stop.
// ---------------------------------------------------------------------------

// Case-insensitive, and tolerant of the journal's "<account> (sim)" ingest label
// on either side — the API strips that suffix now, but a stale cached config or
// a hand-typed identifier shouldn't quietly disable enforcement.
static SCString StripSimSuffix(const SCString& s)
{
  const int n = s.GetLength();
  if (n > 6 && _strnicmp(s.GetChars() + n - 6, " (sim)", 6) == 0)
    return s.Left(n - 6);
  return s;
}

static int AccountNameMatches(const char* configId, const SCString& scAccount)
{
  if (configId == NULL || configId[0] == '\0' || scAccount.GetLength() == 0)
    return 0;
  // CompareNoCase follows strcmp: 0 means equal.
  return StripSimSuffix(SCString(configId)).CompareNoCase(StripSimSuffix(scAccount)) == 0;
}

// The tightest position caps across all unmuted configured accounts. Used only
// when the chart's trade account matches no configured account: a size/risk cap
// is a property of the position sitting on this chart, so the safe reading of an
// unknown account is "the strictest limit you set anywhere" rather than "no
// limit". `LockedOut` is deliberately NOT folded in — that is a fact about one
// specific account, and acting on it without a name match would flatten this
// chart because some OTHER account hit its stop.
static s_EnforcedAccount StrictestPositionCaps(const s_EnforcerState& state)
{
  s_EnforcedAccount out;
  memset(&out, 0, sizeof(out));
  out.DailyMaxLossUsd = -1.0;
  out.MaxOpenPositionRiskUsd = -1.0;
  out.MaxContracts = -1.0;

  for (int i = 0; i < state.AccountCount; ++i)
  {
    const s_EnforcedAccount& a = state.Accounts[i];
    if (a.Muted)
      continue;
    // `> 0` for the same reason as the enforcement guard below: a 0 cap means
    // "no cap", so it must not win the min() and silently become the strictest.
    if (a.MaxOpenPositionRiskUsd > 0 &&
        (out.MaxOpenPositionRiskUsd <= 0 || a.MaxOpenPositionRiskUsd < out.MaxOpenPositionRiskUsd))
      out.MaxOpenPositionRiskUsd = a.MaxOpenPositionRiskUsd;
    if (a.MaxContracts >= 1 && (out.MaxContracts < 1 || a.MaxContracts < out.MaxContracts))
      out.MaxContracts = a.MaxContracts;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Event log (shown on the chart)
// ---------------------------------------------------------------------------

static void LogEvent(SCStudyInterfaceRef sc, s_EnforcerState& state, const char* text)
{
  s_EventLogEntry& e = state.Events[state.EventHead];
  strncpy(e.Text, text, sizeof(e.Text) - 1);
  e.Text[sizeof(e.Text) - 1] = '\0';
  e.Tick = GetTickCount64();
  state.EventHead = (state.EventHead + 1) % MAX_EVENTS;
  sc.AddMessageToLog(SCString().Format("TJ Enforcer: %s", text), 0); // audit trail
}

// Transitions into a healthy state (connected, armed, study loaded) are already
// reported by the permanent status lines above the event list, so putting them
// in the on-chart log too just pushes the actions that matter off the bottom.
// They still go to the Message Log for the audit trail.
static void LogAudit(SCStudyInterfaceRef sc, const char* text)
{
  sc.AddMessageToLog(SCString().Format("TJ Enforcer: %s", text), 0);
}

// ---------------------------------------------------------------------------
// Chart status block, top-left — drawn with SierraChart's SCGraphics API
// (sc.Graphics.*), NOT raw Windows GDI. Raw GDI (TextOut/CreateFont/etc.) is not
// composited onto the chart when "Use OpenGL for Chart Graphics" is enabled, so
// it can be silently invisible; SCGraphics renders in both GDI and OpenGL modes.
// ---------------------------------------------------------------------------

// Draw one left-aligned status line in color `c`. The caller sets the font,
// alignment and background color once before drawing the first line.
static void DrawStatusLine(SCStudyInterfaceRef sc, int x, int y, COLORREF c, const char* text)
{
  n_ACSIL::s_GraphicsColor textColor;
  textColor.SetRGB(GetRValue(c), GetGValue(c), GetBValue(c));
  sc.Graphics.SetTextColor(textColor);
  sc.Graphics.DrawTextAt(SCString(text), x, y);
}

// The GDI callback has no study-instance argument beyond `sc`, so the state
// Short English label for a `cooldownReason` code, for the chart's status block and
// the Message Log. The journal localizes these for the trader; the study can't, so it
// carries fixed labels and falls back to the raw code if the server ever adds one we
// don't know — an unrecognised reason must still print SOMETHING.
static const char* CooldownReasonLabel(const char* code)
{
  if (code == NULL || code[0] == '\0')
    return "";
  if (strcmp(code, "post_close") == 0)
    return "AFTER CLOSE";
  if (strcmp(code, "manual_break") == 0)
    return "MANUAL BREAK";
  if (strcmp(code, "revenge") == 0)
    return "REVENGE ENTRY";
  if (strcmp(code, "cooldown_violation") == 0)
    return "RE-ENTERED TOO SOON";
  if (strcmp(code, "size_escalation") == 0)
    return "SIZE JUMP";
  if (strcmp(code, "consecutive_losses") == 0)
    return "LOSS STREAK";
  if (strcmp(code, "approaching_stop") == 0)
    return "NEAR DAILY STOP";
  if (strcmp(code, "daily_stop") == 0)
    return "DAILY STOP HIT";
  if (strcmp(code, "overtrading") == 0)
    return "OVERTRADING";
  return code;
}

// pointer is fetched from the same persistent slot the study function uses.
static void DrawEnforcerStatus(HWND /*WindowHandle*/, HDC DeviceContext,
                               SCStudyInterfaceRef sc)
{
  s_EnforcerState* state = (s_EnforcerState*)sc.GetPersistentPointer(1);
  if (state == NULL)
    return;

  // Don't paint the status block when the study is hidden (Studies dialog >>
  // Hide Study). SierraChart may still call the GDI function for a hidden
  // study, so we gate it ourselves.
  if (sc.HideStudy)
    return;

  const WebSocketClient* ws = (const WebSocketClient*)sc.GetPersistentPointer(2);
  const int connected = ws && ws->IsConnected();
  const int connecting = ws && ws->IsConnecting();

  const int verbose = sc.Input[3].GetYesNo();
  const ULONGLONG now = GetTickCount64();
  const int cfgAgeSec = state->HaveConfig ? (int)((now - state->ConfigReceivedTick) / 1000) : -1;
  const int stale = state->HaveConfig && (!connected || cfgAgeSec > WS_STALE_SECONDS);

  int cooldownLeft = 0;
  if (state->HaveConfig && state->CooldownSecondsLeftAtReceipt > 0)
  {
    const int elapsed = (int)((now - state->ConfigReceivedTick) / 1000);
    cooldownLeft = state->CooldownSecondsLeftAtReceipt - elapsed;
    if (cooldownLeft < 0)
      cooldownLeft = 0;
  }

  // Colors: green = monitoring, gray = disarmed, yellow = cooldown/stale, red = enforcing.
  COLORREF color = RGB(120, 120, 120);
  char headline[160];
  if (!state->HaveConfig)
  {
    strcpy(headline, connected ? "TJ ENFORCER: WAITING FOR CONFIG..."
           : connecting ? "TJ ENFORCER: CONNECTING..." : "TJ ENFORCER: WS DISCONNECTED");
    color = RGB(200, 170, 0);
  }
  else if (stale)
  {
    if (!connected)
      strcpy(headline, "TJ ENFORCER: WS DISCONNECTED - NOT ACTING");
    else
      sprintf(headline, "TJ ENFORCER: STALE CONFIG (%ds old) - NOT ACTING", cfgAgeSec);
    color = RGB(200, 170, 0);
  }
  else if (!state->Enabled)
    strcpy(headline, "TJ ENFORCER: DISARMED (app setting)");
  else if (cooldownLeft > 0)
  {
    // The cause, appended as " (REASON)" when the config carried one. `headline` is
    // 160 bytes and the longest label is ~20, so the sprintf below stays well inside.
    const char* reason = CooldownReasonLabel(state->CooldownReason);
    char why[40] = "";
    if (reason[0] != '\0')
      sprintf(why, " (%s)", reason);

    if (state->WeOwnTradingLock)
    {
      // Cooldown active and we've engaged the platform lock (trader is flat).
      sprintf(headline, "TJ ENFORCER: COOLDOWN LOCK %d:%02d%s", cooldownLeft / 60,
              cooldownLeft % 60, why);
      color = RGB(220, 60, 60);
    }
    else
    {
      // Cooldown active but not locked yet — a position is still open (lock
      // deferred so you can close it) or the lock is disabled by input.
      sprintf(headline, "TJ ENFORCER: COOLDOWN %d:%02d - NOT LOCKED%s", cooldownLeft / 60,
              cooldownLeft % 60, why);
      color = RGB(200, 170, 0);
    }
  }
  else
  {
    strcpy(headline, "TJ ENFORCER: MONITORING");
    color = RGB(40, 160, 80);
  }

  // SCGraphics setup — font/alignment/background set once, then one call/line.
  // NOTE: s_GraphicsFont::m_Height is in POINTS, not pixels. The line advance
  // must therefore be derived from the point size and the display DPI, or the
  // lines overlap each other (10pt at 96dpi is ~13px, at 144dpi ~20px).
  const int FONT_POINTS = 10;
  sc.Graphics.SetTextAlign(TA_NOUPDATECP);
  n_ACSIL::s_GraphicsFont statusFont;
  statusFont.m_Height = FONT_POINTS;
  statusFont.m_Weight = FW_BOLD;
  sc.Graphics.SetTextFont(statusFont);
  n_ACSIL::s_GraphicsColor bgColor;
  bgColor.SetRGB(20, 20, 20);
  sc.Graphics.SetBackgroundColor(bgColor);

  const int dpiY = DeviceContext ? GetDeviceCaps(DeviceContext, LOGPIXELSY) : 96;
  const int fontPixels = MulDiv(FONT_POINTS, dpiY > 0 ? dpiY : 96, 72);
  const int lineHeight = fontPixels + 4; // uniform advance + leading, no overlap

  // Anchor to the chart region rather than a fixed y=16. Sierra paints its own
  // header rows (symbol/values line, DPL, ...) INSIDE the top of region 1 and
  // exposes no height for them, so the number of rows to skip is a user input
  // (default 2) — the row count depends on the chart's Chart Values settings.
  int headerRows = sc.Input[4].GetInt();
  if (headerRows < 0)
    headerRows = 0;
  const int x = sc.ChartRegion1LeftCoordinate + 8;
  int y = sc.ChartRegion1TopCoordinate + 8 + headerRows * lineHeight;
  DrawStatusLine(sc, x, y, color, headline);
  y += lineHeight;

  // WebSocket connection line — only when something is wrong. A healthy socket
  // is the normal case and needs no line; the states worth interrupting for are
  // "not connected yet" and "lost it".
  if (!connected)
  {
    DrawStatusLine(sc, x, y,
                   connecting ? RGB(200, 170, 0) : RGB(220, 60, 60),
                   connecting ? "ws: connecting..." : "ws: DISCONNECTED (retrying)");
    y += lineHeight;
  }

  if (state->HaveConfig)
  {
    // THIS chart's account only. The status block used to count `lockedOut`
    // across every configured account, so one account hitting its daily stop
    // painted "DAILY STOP HIT" in red on every chart — including a chart trading
    // a perfectly healthy account with a winning position on it. The study acts
    // chart-scoped, so it must report chart-scoped too.
    const s_EnforcedAccount* chartAccount = NULL;
    for (int i = 0; i < state->AccountCount; ++i)
    {
      if (AccountNameMatches(state->Accounts[i].Identifier, sc.SelectedTradeAccount))
      {
        chartAccount = &state->Accounts[i];
        break;
      }
    }

    // The config summary is mostly static (settings rarely change), so it's
    // only drawn when the "Verbose status text" input is on.
    if (verbose)
    {
      // Account identifiers are never drawn here — the GDI status is visible during
      // screen-sharing/streaming, so it must not leak which account is trading.
      char line[192];
      if (chartAccount != NULL)
        sprintf(line, "cfg %ds ago | this chart%s | caps %.0f contracts / $%.0f | %d accounts%s",
                cfgAgeSec, chartAccount->Muted ? " (MUTED)" : "",
                chartAccount->MaxContracts, chartAccount->MaxOpenPositionRiskUsd,
                state->AccountCount, sc.GlobalTradeSimulationIsOn ? " | SIM MODE" : "");
      else
        sprintf(line, "cfg %ds ago | this chart: unmatched - using strictest caps | %d accounts%s",
                cfgAgeSec, state->AccountCount,
                sc.GlobalTradeSimulationIsOn ? " | SIM MODE" : "");
      DrawStatusLine(sc, x, y, RGB(150, 150, 150), line);
      y += lineHeight;
    }

    // The daily-stop banner is a live warning — always shown, but only for the
    // account this chart actually trades.
    if (state->Enabled && !stale && chartAccount != NULL && !chartAccount->Muted &&
        chartAccount->LockedOut)
    {
      DrawStatusLine(sc, x, y, RGB(220, 60, 60), "DAILY STOP HIT - FLATTENING & HOLDING FLAT");
      y += lineHeight;
    }
  }

  // Recent actions, newest first ("Ns ago"). Stops at the bottom of the region
  // so a full event buffer never draws over the chart's lower edge, and drops
  // anything older than EVENT_MAX_AGE_MS so the log doesn't accumulate stale
  // entries forever (entries are newest-first, so age only increases as we
  // walk the loop -- the first stale entry means the rest are stale too).
  const int maxY = sc.ChartRegion1BottomCoordinate - lineHeight;
  for (int i = 0; i < MAX_EVENTS && y <= maxY; ++i)
  {
    const int idx = (state->EventHead - 1 - i + MAX_EVENTS * 2) % MAX_EVENTS;
    const s_EventLogEntry& e = state->Events[idx];
    if (e.Text[0] == '\0')
      continue;
    const ULONGLONG ageMs = now - e.Tick;
    if (ageMs > EVENT_MAX_AGE_MS)
      break;
    char line[192];
    sprintf(line, "%4ds ago  %s", (int)(ageMs / 1000), e.Text);
    DrawStatusLine(sc, x, y, RGB(150, 150, 150), line);
    y += lineHeight;
  }
}

// ---------------------------------------------------------------------------
// The study function
// ---------------------------------------------------------------------------

SCSFExport scsf_TradingJournalEnforcer(SCStudyInterfaceRef sc)
{
  SCInputRef Input_WsUrl = sc.Input[0];
  SCInputRef Input_LogDiag = sc.Input[1];
  SCInputRef Input_UseTradingLock = sc.Input[2];
  SCInputRef Input_Verbose = sc.Input[3];
  SCInputRef Input_HeaderRows = sc.Input[4];

  if (sc.SetDefaults)
  {
    sc.GraphName = "Trading Journal Enforcer";
    sc.StudyDescription =
      "Enforces the Trading Journal's discipline rules: locks trading during a "
      "cooldown, flattens accounts at their daily stop, and flattens open positions that "
      "exceed their risk cap. Receives config over a WebSocket (pushed instantly on "
      "change); see the README for setup.";
    // Bumped when a new input is added, so SierraChart re-applies defaults to
    // study instances already placed on charts (otherwise the new input reads 0).
    sc.StudyVersion = 2;
    sc.AutoLoop = 0;
    sc.UpdateAlways = 1;   // enforce between bars/ticks, every chart update
    sc.GraphRegion = 0;
    sc.CalculationPrecedence = LOW_PREC_LEVEL;
    // Required whenever a study uses the trading functions — SierraChart's own
    // TradingSystem.cpp sample says so verbatim. Without it Sierra does not
    // maintain the trade statistics and position data behind sc.GetTradePosition,
    // so PositionQuantity / OpenProfitLoss are not reliable. Every rule here reads
    // exactly those two fields.
    sc.MaintainTradeStatisticsAndTradesData = 1;
    sc.FreeDLL = 0;        // must stay loaded: the WebSocket client owns a
    // background thread and the persistent state.
    sc.p_GDIFunction = DrawEnforcerStatus; // register in SetDefaults too (the
    // shipped GDIExample.cpp does this); it is also
    // (re)set on every iteration further below.

    Input_WsUrl.Name = "Journal WebSocket URL";
    Input_WsUrl.SetString("ws://localhost:3001/api/cockpit/enforcement/ws");

    Input_LogDiag.Name = "Log WebSocket diagnostics";
    Input_LogDiag.SetYesNo(0);

    Input_UseTradingLock.Name = "Use Trading Locked (block new orders)";
    Input_UseTradingLock.SetYesNo(1);

    Input_Verbose.Name = "Verbose status text";
    Input_Verbose.SetYesNo(0);

    Input_HeaderRows.Name = "Status text: chart header rows to clear";
    Input_HeaderRows.SetInt(2);
    Input_HeaderRows.SetIntLimits(0, 10);

    return;
  }

  // --- persistent state ---------------------------------------------------
  s_EnforcerState* state = (s_EnforcerState*)sc.GetPersistentPointer(1);
  if (state == NULL)
  {
    state = (s_EnforcerState*)sc.AllocateMemory(sizeof(s_EnforcerState));
    if (state == NULL)
      return;
    memset(state, 0, sizeof(s_EnforcerState));
    sc.SetPersistentPointer(1, state);
    // Startup marker: confirms the study is loaded and actually running. If you
    // see THIS in the Message Log but no status text on the chart, the study is
    // fine and the problem is chart rendering (see "Use OpenGL for Chart
    // Graphics" in the README troubleshooting).
    LogAudit(sc, "study loaded - enforcer running");
    // Log the URL actually in use: chartbooks persist this input, so it can
    // differ from the SetDefaults value on any pre-existing chart.
    sc.AddMessageToLog(
      SCString().Format("TJ Enforcer: journal URL %s",
                        NormalizeWsUrl(Input_WsUrl.GetString()).c_str()), 0);
  }

  if (sc.LastCallToFunction)
  {
    // Never leave a dangling lock we own behind — unless it was the trader's own
    // lock before we took it over, which must survive us.
    if (state->WeOwnTradingLock && !state->LockPreexisting)
      sc.SetTradingLockState(0);
    // Tear down the WebSocket client (joins its background thread).
    WebSocketClient* client = (WebSocketClient*)sc.GetPersistentPointer(2);
    if (client != NULL)
    {
      client->Disconnect();
      delete client;
      sc.SetPersistentPointer(2, NULL);
    }
    sc.FreeMemory(state);
    sc.SetPersistentPointer(1, NULL);
    return;
  }

  sc.p_GDIFunction = DrawEnforcerStatus;

  // Always route to the trade service. This flag selects the ORDER ENGINE, not
  // the live/sim destination:
  //   1 => Sierra's trade service, which itself honours Trade >> Trade Simulation
  //        Mode and books against the real trade account (live or sim).
  //   0 => the chart's INTERNAL back-test order engine, which has no trade
  //        accounts at all.
  // SierraChart's own sample studies use `!sc.GlobalTradeSimulationIsOn` here, but
  // that is for backtestable auto-traders that WANT the chart engine when the user
  // flips on simulation. An enforcer must act on the trader's actual account, so
  // that convention is wrong for us: with 0, the account-scoped
  // FlattenPositionsAndCancelOrdersForTradeAccount had nothing to act on and
  // logged "No working orders to cancel for Symbol and Account" against the
  // non-sim side of the account while the real position sat in the simulated one.
  // (This line previously carried the blame for the original "flatten does nothing
  // in simulation" bug; the actual cause of that was the "<account> (sim)"
  // identifier mismatch, since fixed on the journal side.)
  // Must be set outside the SetDefaults block to take effect.
  sc.SendOrdersToTradeService = !sc.GlobalTradeSimulationIsOn;

  const ULONGLONG now = GetTickCount64();

  // --- WebSocket: ensure connected, drain any pushed config ----------------
  WebSocketClient* client = (WebSocketClient*)sc.GetPersistentPointer(2);
  // The client caches its URL, so an edited input needs a rebuild to take hold.
  if (client != NULL && client->Url() != NormalizeWsUrl(Input_WsUrl.GetString()))
  {
    client->Disconnect(); // joins the worker before we free it
    delete client;
    client = NULL;
    sc.SetPersistentPointer(2, NULL);
    LogEvent(sc, *state, "websocket URL changed - reconnecting");
  }
  if (client == NULL)
  {
    client = new WebSocketClient(Input_WsUrl.GetString(), sc, Input_LogDiag.GetYesNo() != 0);
    sc.SetPersistentPointer(2, client);
  }
  client->SetDebug(Input_LogDiag.GetYesNo() != 0); // honour a mid-session toggle
  client->FlushPendingLogs(); // surface worker diagnostics to the Message Log
  client->Connect();          // no-op if connected/connecting; 5s reconnect backoff

  if (client->HasNewData())
  {
    std::vector<std::string> msgs = client->DrainMessages();
    for (size_t i = 0; i < msgs.size(); ++i)
    {
      const SCString body = msgs[i].c_str();
      s_EnforcerState parsed = *state; // keep runtime fields
      if (ParseEnforcementConfig(body, parsed))
      {
        parsed.ConfigReceivedTick = now; // freshness anchor: any message counts
        *state = parsed;
      }
      else
      {
        LogEvent(sc, *state, "config parse failed");
        // The body is the only clue when this fires; log a bounded prefix so
        // a malformed/partial frame can be identified from the Message Log.
        SCString detail;
        detail.Format("TJ Enforcer: unparsed body (%d bytes): %.300s",
                      body.GetLength(), body.GetChars());
        // Flag 0: never raise the Message Log window over the charts mid-session.
        sc.AddMessageToLog(detail, 0);
      }
    }
  }

  // --- decide + act --------------------------------------------------------
  // Arming comes only from the journal's "Arm enforcement" setting (config
  // `enabled`) — there is no study-side arm switch.
  const int connected = client->IsConnected();
  const int cfgAgeSec = state->HaveConfig ? (int)((now - state->ConfigReceivedTick) / 1000) : 0;
  // Fail-open: stop acting if we've never had config, the socket is down, or no
  // message (incl. heartbeat) has arrived within the staleness window.
  const int stale = !state->HaveConfig || !connected || cfgAgeSec > WS_STALE_SECONDS;
  const int armed = state->HaveConfig && state->Enabled && !stale;

  // Audit trail for the two states that decide whether the study can act at all.
  // Logged on TRANSITION only (never per tick) so the Message Log stays readable,
  // and unconditionally — losing enforcement must not depend on a debug input.
  const int connectedSign = connected ? 1 : -1;
  if (state->PrevConnected != connectedSign)
  {
    if (state->PrevConnected != 0) // don't log the pre-first-connect state
    {
      if (connected)
        LogAudit(sc, "journal connected");
      else
        LogEvent(sc, *state, "journal DISCONNECTED");
    }
    state->PrevConnected = connectedSign;
  }

  const int armedSign = armed ? 1 : -1;
  if (state->PrevArmed != armedSign)
  {
    if (armed)
      LogAudit(sc, "ARMED - enforcing");
    else
    {
      // Name the reason: which of the three fail-open conditions tripped.
      const char* why = !state->HaveConfig ? "no config received"
                        : !connected                     ? "socket down"
                        : cfgAgeSec > WS_STALE_SECONDS   ? "config stale"
                        : "disabled in journal";
      SCString msg;
      msg.Format("NOT ARMED - not enforcing (%s)", why);
      LogAudit(sc, msg.GetChars());
    }
    state->PrevArmed = armedSign;
  }

  int cooldownLeft = 0;
  if (state->HaveConfig && state->CooldownSecondsLeftAtReceipt > 0)
  {
    cooldownLeft = state->CooldownSecondsLeftAtReceipt - (int)((now - state->ConfigReceivedTick) /
                   1000);
    if (cooldownLeft < 0)
      cooldownLeft = 0;
  }

  int anyOpenPosition = 0; // this chart holds a position (gates the cooldown lock)

  // Diagnostics, throttled to ~10s so an UpdateAlways study doesn't flood the
  // Message Log. Enforcement here is silent by nature — every rule is gated on
  // this chart holding a position, so anything that makes the position read as
  // flat, or the limits resolve to "no cap", disables the study without an error.
  // These lines are the only way to see that from the outside.
  const int dumpPositions = Input_LogDiag.GetYesNo() &&
                            (state->LastPositionDumpTick == 0 || now - state->LastPositionDumpTick >= 10000);
  if (dumpPositions)
  {
    state->LastPositionDumpTick = now;

    // Ground truth, independent of anything the journal sent: every position
    // record SierraChart currently holds, with the EXACT symbol and trade
    // account strings it stores them under. Nothing below depends on those
    // strings any more, but they are what tells you whether the chart you
    // applied the study to is the one holding the position you expected.
    sc.AddMessageToLog(
      SCString().Format(
        "TJ Enforcer: routing -> simMode=%d sendToTradeService=%d selectedAccount='%s' "
        "chartSymbol='%s' autoTradingEnabled=%d",
        sc.GlobalTradeSimulationIsOn, sc.SendOrdersToTradeService,
        sc.SelectedTradeAccount.GetChars(), sc.Symbol.GetChars(),
        sc.IsAutoTradingEnabled),
      0);

    // Bounded: the API signals the end by returning 0, but a diagnostic must not
    // be able to hang the chart thread if that ever fails to happen.
    for (int idx = 0; idx < 256; ++idx)
    {
      s_SCPositionData scPos;
      if (!sc.GetTradePositionByIndex(scPos, idx))
        break;
      sc.AddMessageToLog(
        SCString().Format(
          "TJ Enforcer: SC position[%d] acct='%s' sym='%s' qty=%.0f openPL=%.2f "
          "workingOrders=%d",
          idx, scPos.TradeAccount.GetChars(), scPos.Symbol.GetChars(),
          scPos.PositionQuantity, scPos.OpenProfitLoss, scPos.WorkingOrdersExist),
        0);
    }
  }

  if (armed)
  {
    // Read THIS CHART's position and act on THIS CHART — no account addressing
    // anywhere. sc.GetTradePosition and sc.FlattenAndCancelAllOrders both work
    // on the chart's own symbol and trade account, which is by definition the
    // account the trader is actually trading here. Addressing accounts by name
    // is what kept failing: the by-name flatten reported success while acting on
    // a different side of the account than the one holding the position.
    //
    // NOT memset: s_SCPositionData holds SCString members (Symbol, TradeAccount),
    // so zeroing it raw corrupts them. Its default member initializers already
    // zero every numeric field.
    s_SCPositionData pos;
    sc.GetTradePosition(pos);
    const double qty = pos.PositionQuantity;
    const double absQty = qty < 0 ? -qty : qty;
    if (qty != 0)
      anyOpenPosition = 1;

    // Open P/L in ACCOUNT CURRENCY, computed here rather than taken from
    // pos.OpenProfitLoss.
    //
    // The risk cap is a dollar amount, so the value compared against it must be
    // dollars. pos.OpenProfitLoss was NOT: on a 1-contract NQ position it reported
    // -2.50, which is the raw POINT move (10 ticks). NQ moves in $5.00 ticks, so a
    // 1-lot can never show a P/L of -2.50 dollars — the true figure was -$50.00.
    // Comparing that against a $200 cap made the rule 20x too lenient on NQ (it
    // would have needed a 200-POINT move to fire), and the error scales with each
    // instrument's point value, so it was silently different per symbol.
    //
    // $/point = CurrencyValuePerTick / TickSize (NQ: 5.00 / 0.25 = 20). qty is
    // signed, so a short that moves down yields (last - avg) < 0 times qty < 0 =
    // a gain, with no direction special-case.
    const double usdPerPoint =
      sc.TickSize > 0 ? (double)sc.CurrencyValuePerTick / (double)sc.TickSize : 0.0;
    const int canPriceRisk =
      usdPerPoint > 0 && sc.LastTradePrice > 0 && pos.AveragePrice > 0 && qty != 0;
    const double openPlUsd =
      canPriceRisk ? qty * ((double)sc.LastTradePrice - pos.AveragePrice) * usdPerPoint : 0.0;

    // Names are still needed to choose WHICH limits apply — but only to choose
    // them, never to act. No match => strictest position caps across your
    // accounts, so an unrecognised account is capped rather than unlimited.
    const s_EnforcedAccount* matched = NULL;
    for (int i = 0; i < state->AccountCount; ++i)
    {
      if (state->Accounts[i].Muted)
        continue;
      if (AccountNameMatches(state->Accounts[i].Identifier, sc.SelectedTradeAccount))
      {
        matched = &state->Accounts[i];
        break;
      }
    }
    const s_EnforcedAccount fallback = StrictestPositionCaps(*state);
    const s_EnforcedAccount& rules = matched ? *matched : fallback;

    // A muted account matches nothing above, so `matched` stays NULL and the
    // fallback caps would still act. Muting must mean exempt — check explicitly.
    int mutedChartAccount = 0;
    for (int i = 0; i < state->AccountCount; ++i)
    {
      if (state->Accounts[i].Muted &&
          AccountNameMatches(state->Accounts[i].Identifier, sc.SelectedTradeAccount))
        mutedChartAccount = 1;
    }

    if (dumpPositions)
    {
      sc.AddMessageToLog(
        SCString().Format(
          "TJ Enforcer: chart acct='%s' sym='%s' qty=%.0f | rules from %s "
          "(contracts=%.0f riskUsd=%.0f lockedOut=%d) muted=%d",
          sc.SelectedTradeAccount.GetChars(), sc.Symbol.GetChars(), qty,
          matched ? matched->Identifier : "STRICTEST (no name match)",
          rules.MaxContracts, rules.MaxOpenPositionRiskUsd,
          matched ? matched->LockedOut : 0, mutedChartAccount),
        0);

      // Show the whole conversion, not just the result. If openPlUsd and
      // scReported disagree, or $/point isn't what the instrument is actually
      // worth, the chart's Symbol Settings (tick size / currency value per tick)
      // are the thing to check — the risk cap is only as right as those two.
      sc.AddMessageToLog(
        SCString().Format(
          "TJ Enforcer: risk -> tick=%g valuePerTick=%g $/point=%g | avg=%g last=%g "
          "=> openPL=$%.2f (SC reported %.2f)%s",
          (double)sc.TickSize, (double)sc.CurrencyValuePerTick, usdPerPoint,
          pos.AveragePrice, (double)sc.LastTradePrice, openPlUsd, pos.OpenProfitLoss,
          canPriceRisk ? "" : " | NOT PRICEABLE - risk cap skipped"),
        0);
    }

    // The breach reason, worst-first — empty means no breach. A single
    // chart-scoped flatten serves all three rules, so this resolves to one
    // reason and one rate limit rather than three of each.
    SCString reason;
    if (!mutedChartAccount && qty != 0)
    {
      // Daily stop needs a NAME match: it's a fact about one specific account,
      // and firing it off the strictest-fallback would flatten this chart
      // because some other account hit its stop.
      if (matched != NULL && matched->LockedOut)
        reason = "daily stop";
      // `> 0`, not `>= 0`, matching the daily stop's own `stop > 0` guard on the
      // journal side. A cap of exactly 0 passes validation (`lossOr` allows it)
      // and would mean "flatten the instant the position is not profitable" —
      // which fires on essentially every entry, since open P/L starts at or just
      // below zero. Zero means "no cap", as it does for the daily stop.
      //
      // canPriceRisk gates on having a usable $/point: without it we'd be
      // comparing an unpriced number against a dollar cap, which is exactly the
      // bug this replaced. Fail OPEN (skip the rule) rather than guess — the
      // contracts cap below is unit-free and still applies.
      else if (rules.MaxOpenPositionRiskUsd > 0 && canPriceRisk &&
               openPlUsd <= -rules.MaxOpenPositionRiskUsd)
        reason.Format("open P/L $%.2f past cap $%.0f", openPlUsd,
                      rules.MaxOpenPositionRiskUsd);
      else if (rules.MaxContracts >= 1 && absQty > rules.MaxContracts)
        reason.Format("%.0f contracts past cap %.0f", absQty, rules.MaxContracts);
    }

    // 5s: long enough that a flatten's own fills settle before we re-check,
    // short enough to re-flatten promptly if the trader re-enters.
    if (reason.GetLength() > 0 && now - state->LastFlattenTick >= 5000)
    {
      state->LastFlattenTick = now;
      const int r = sc.FlattenAndCancelAllOrders();
      state->LastFlattenResult = r;
      // No account identifier here either (see the SCGraphics status draw above) — this
      // text lands in the on-chart recent-actions log, drawn the same way.
      SCString msg;
      msg.Format("FLATTEN (%s) -> %s", reason.GetChars(), r > 0 ? "ok" : "FAILED");
      LogEvent(sc, *state, msg.GetChars());
    }
  }

  // --- trading lock -------------------------------------------------------
  // The platform-wide lock is used for a COOLDOWN only — either kind, the manual
  // timer or the automatic post-close window (the server resolves which; see
  // cooldownEndsAtUtc) — and only once this chart is flat, so an open position can
  // still be managed/closed during the cooldown, but no NEW position can be opened
  // once flat. anyOpenPosition is re-read every call and the study runs on every
  // chart update (sc.UpdateAlways), so a deferred lock engages on the first update
  // after the position goes flat. The lock itself IS
  // platform-wide even though the flat check is chart-scoped; with the study on
  // several charts, each releases only while its own chart holds a position, and
  // the last one to go flat engages the lock. A daily-stop lockout never locks
  // the platform (that would stop the trader working their other accounts); it
  // only flattens this chart (above) if the trader re-enters on it.
  const int wantLock = armed && Input_UseTradingLock.GetYesNo() &&
                       cooldownLeft > 0 && !anyOpenPosition;

  if (wantLock)
  {
    if (!state->WeOwnTradingLock)
    {
      // Take ownership on the transition, whatever the lock's current state.
      // Gating this on !sc.TradingIsLocked (as it did) lost ownership entirely when
      // the trader already had Trading Locked on: the flag stayed 0, the chart
      // claimed "NOT LOCKED", and the cooldown's end never released the lock.
      state->LockPreexisting = sc.TradingIsLocked ? 1 : 0;
      state->WeOwnTradingLock = 1;
      // Name the cause in the audit trail too — "why is my platform locked" must be
      // answerable from the Message Log alone, without the journal open.
      const char* reason = CooldownReasonLabel(state->CooldownReason);
      SCString msg;
      msg.Format("TRADING LOCKED (cooldown%s%s)%s", reason[0] ? ": " : "", reason,
                 state->LockPreexisting ? " - was already locked" : "");
      LogEvent(sc, *state, msg.GetChars());
    }
    // Re-assert every pass: if the lock is cleared mid-cooldown it goes straight
    // back on. An enforcer that can be clicked off is not an enforcer.
    if (!sc.TradingIsLocked)
      sc.SetTradingLockState(1);
  }
  else if (state->WeOwnTradingLock)
  {
    // Never hand back a state the trader didn't have: if Trading Locked was on
    // before the cooldown, it stays on.
    if (sc.TradingIsLocked && !state->LockPreexisting)
    {
      sc.SetTradingLockState(0);
      LogEvent(sc, *state, "trading unlocked");
    }
    state->WeOwnTradingLock = 0;
    state->LockPreexisting = 0;
  }
}
