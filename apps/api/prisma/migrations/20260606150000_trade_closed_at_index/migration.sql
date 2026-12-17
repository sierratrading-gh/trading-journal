-- Calendar buckets realized P/L by close-day across accounts — a close-time range scan.
CREATE INDEX "trade_accountId_closedAtUtc_idx" ON "trade"("accountId", "closedAtUtc");
