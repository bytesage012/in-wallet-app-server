# In-Wallet App Server

Backend service for the In-Wallet Application.

## Tech Stack
- **Runtime**: Node.js
- **Framework**: Express.js
- **Language**: TypeScript
- **Database**: PostgreSQL
- **ORM**: Prisma
- **Authentication**: JWT & bcryptjs

## Getting Started

1. Install dependencies:
   ```bash
   npm install
   ```
2. Setup Environment Variables in `.env`
3. Run migrations:
   ```bash
   npx prisma migrate dev
   ```
4. Start development server:
   ```bash
   npm run dev
   ```

## Features
- RESTful API endpoints
- User authentication and authorization
- Secure transaction handling
- Input validation using Zod
