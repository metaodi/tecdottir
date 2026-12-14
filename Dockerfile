FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN mkdir -p /app/data && chown node:node /app/data

USER node
ENV PORT=8080
ENV DATA_DIR=/app/data
EXPOSE 8080

CMD ["node", "app.js"]
