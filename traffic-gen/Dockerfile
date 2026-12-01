# OTel JS 3.x requires Node >= 22.15; Node 20 is EOL.
FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY src ./src

ENV NODE_ENV=production
EXPOSE 8080

CMD ["node", "--enable-source-maps", "src/index.js"]
