# AI Rental Manager

AI-assisted operations dashboard for short-term rental businesses.

## MVP
- Properties and availability
- Booking requests with server-side overlap protection
- Cleaning and maintenance tasks
- Admin dashboard protected by an access token
- AI assistant endpoint reserved for a grounded tool-calling integration

## Requirements
- Node.js 20+
- PostgreSQL 14+

## Local setup
1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` and a long random `ADMIN_TOKEN`.
3. Run `npm install`.
4. Run `npm start`.
5. Open http://localhost:3000.

The database schema is created automatically on startup.

## Important
This is an MVP foundation, not a production-ready booking/payment system. Before accepting real guest data or payments, add HTTPS-only deployment, backups, audit logging, rate limiting, privacy controls, payment-provider integration, and operational monitoring. Pending bookings reserve dates until explicitly cancelled or confirmed.

## Deployment
A Render Blueprint is provided in `render.yaml`. Review the selected plans and persistent-data limitations in Render before applying it.
