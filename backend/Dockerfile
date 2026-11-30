FROM python:3.11-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/srv/punarnirman/backend \
    PUNARNIRMAN_STATE_DIR=/var/lib/punarnirman
WORKDIR /srv/punarnirman

COPY backend/requirements.txt backend/requirements-lock.txt backend/requirements-geo.txt /tmp/requirements/

RUN apt-get update \
    && apt-get install -y --no-install-recommends libexpat1 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r /tmp/requirements/requirements.txt -r /tmp/requirements/requirements-geo.txt \
    && useradd --system --uid 10001 --no-create-home planner \
    && install -d -o planner -g planner /var/lib/punarnirman

COPY backend/app backend/app
COPY data/synthetic data/synthetic
COPY data/processed/dharavi data/processed/dharavi
COPY data/demo data/demo
COPY benchmarks/results/results.json benchmarks/results/results.json

USER planner
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
