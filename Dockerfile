FROM node:20-alpine AS development

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build

FROM node:20-alpine AS production

ARG NODE_ENV=production
ENV NODE_ENV=${NODE_ENV}

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm install --omit=dev

COPY --from=development /usr/src/app/dist ./dist

# --max-semi-space-size sube el tamano de la nursery del GC: la solucion genera
# muchos objetos de vida muy corta (los Slot materializados por respuesta) y una
# nursery mas grande hace que mueran ahi en vez de promoverse al heap viejo.
ENV NODE_OPTIONS="--max-semi-space-size=64"

CMD ["node", "dist/main"]
