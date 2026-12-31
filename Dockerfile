FROM node:26.15.1-slim

# The version `packageManager` pins in package.json.
RUN npm install --global pnpm@10.34.10

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/framework/package.json packages/framework/package.json
RUN pnpm install --frozen-lockfile --prod

COPY . .
USER node

# Node runs the TypeScript sources directly. Pick a role with `--role=web|worker|relay|scheduler|all`.
CMD ["node", "src/app/main.ts"]
