FROM node:20-alpine

WORKDIR /app

# Copy package files first for better caching
COPY package*.json ./

# Install dependencies
RUN npm install --omit=dev

# Copy application code
COPY src/ ./src/

# Create state directory
RUN mkdir -p /app/state

# Expose port
EXPOSE 8080

# Start the application
CMD ["npm", "start"]
