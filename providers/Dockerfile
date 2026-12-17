# syntax=docker/dockerfile:1
# Unified container image for Trading Journal external data providers (`providers/`).
# Runs as an unprivileged user (`provider`) and talks outbound-only to Core (`http://app:3001`)
# authenticated via `INGEST_API_KEY`.

FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN groupadd --system provider && useradd --system --gid provider --create-home provider

WORKDIR /opt/providers

COPY providers/sdk-python /opt/providers/sdk-python
RUN pip install --no-cache-dir --upgrade pip \
  && pip install --no-cache-dir /opt/providers/sdk-python "databento>=0.93" "pandas>=3.1" "numpy>=2.5" "tzdata>=2026.1"

COPY providers/market-data /opt/providers/market-data
COPY providers/trade-activity /opt/providers/trade-activity
COPY providers/supervisor.py /opt/providers/supervisor.py

RUN mkdir -p /data/state /data/csv-drop && chown -R provider:provider /opt/providers /data

USER provider
