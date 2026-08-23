FROM node:20-alpine AS frontend-build

WORKDIR /app/frontend

COPY frontend/package.json frontend/yarn.lock ./
RUN yarn install --frozen-lockfile

COPY frontend ./

ARG REACT_APP_API_URL=/api
ENV REACT_APP_API_URL=${REACT_APP_API_URL}
ARG REACT_APP_WS_URL=
ENV REACT_APP_WS_URL=${REACT_APP_WS_URL}

RUN yarn build

FROM node:20-alpine AS runtime

WORKDIR /app

COPY package.json yarn.lock ./
COPY backend/package.json backend/yarn.lock ./backend/
RUN yarn install --frozen-lockfile --production=true \
  && yarn --cwd backend install --frozen-lockfile --production=true

COPY backend ./backend
COPY index.js ./index.js
COPY --from=frontend-build /app/frontend/build ./frontend/build

ENV NODE_ENV=production
ENV PORT=2022

EXPOSE 2022

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O - http://127.0.0.1:2022/api/health > /dev/null || exit 1

USER node

CMD ["node", "index.js"]
