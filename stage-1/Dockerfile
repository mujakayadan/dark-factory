node:20-alpine

WORKDIR /app

COPY package*.json ./

RUN npm install --production

COPY . .

EXPOSE ${PORT:-8080}

CMD ["npm", "start"]
