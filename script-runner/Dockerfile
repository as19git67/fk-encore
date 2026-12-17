# The assistant's script runner (documentation/plans/assistent-skripte.md).
# Nothing in this image is worth reaching: no app code, no secrets, no data.
# The compose file runs it read-only, without capabilities, on an internal
# network that only the app shares, with memory, CPU and process limits.
FROM node:22-alpine

WORKDIR /runner
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src

USER node
ENV NODE_ENV=production PORT=7070
EXPOSE 7070
HEALTHCHECK --interval=1m --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('net').connect(7070,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"
CMD ["node", "src/main.mjs"]
