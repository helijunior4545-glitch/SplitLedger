FROM node:22-alpine
WORKDIR /app
COPY stellar/package.json stellar/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --chown=node:node stellar/ ./
USER node
ENV PORT=8000
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD ["node","-e","fetch('http://127.0.0.1:8000/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node","server.mjs"]
