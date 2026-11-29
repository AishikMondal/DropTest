FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# The same packages imported apps may use. Nothing is installed at run time.
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && rm /tmp/requirements.txt \
    && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin runner

WORKDIR /srv/runner
COPY main.py telemetry.py .

USER 10001
EXPOSE 9000 8100
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "9000"]
