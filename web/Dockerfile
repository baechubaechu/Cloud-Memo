# syntax=docker/dockerfile:1
# 화면을 정적 파일로 빌드해서 Caddy 이미지에 담는다. 실행 중에는 Node 가 없다.
# Caddyfile 은 compose 가 프로필에 맞는 것을 마운트한다 (caddy/Caddyfile, caddy/Caddyfile.hub).

# 음성 인식 모델과 엔진 (약 42MB). 버전이 바뀔 때만 다시 받는다 (docs/TRANSCRIBE.md).
FROM node:22-alpine AS stt
WORKDIR /stt
COPY stt-files.json fetch-stt.mjs ./
RUN node fetch-stt.mjs /stt/out

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
WORKDIR /app
COPY . .
# 비워 두면 화면과 같은 주소의 /api 를 쓴다 (기본). 다른 주소의 API 를 쓸 때만 지정.
ARG NEXT_PUBLIC_API_URL=
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
RUN npm run build

FROM caddy:2-alpine
COPY --from=builder /app/out /srv
COPY --from=stt /stt/out /srv/stt
EXPOSE 80 443
