FROM python:3.13-slim

WORKDIR /app

# Install system libs for Pillow / trimesh if needed
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml README.md main.py ./
COPY config ./config
COPY rules ./rules
COPY skills ./skills
COPY src ./src

RUN pip install --no-cache-dir .

ENV DESIGN_AGENT_HOST=0.0.0.0
ENV DESIGN_AGENT_PORT=8787

EXPOSE 8787

CMD ["python", "main.py"]
