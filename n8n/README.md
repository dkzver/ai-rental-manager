# n8n integration (next phase)

The current MVP exposes authenticated REST endpoints for properties, bookings, and tasks. Do not expose the admin token in public workflows.

Suggested workflow:
1. Telegram Trigger receives a guest message.
2. Normalize dates, guest count, contact, and requested property.
3. Ask the backend for authoritative availability (a dedicated read-only availability endpoint will be added before enabling guest self-service).
4. Use an LLM only to interpret intent and draft a response; never let it invent availability, prices, or booking confirmation.
5. Send uncertain cases, date conflicts, discounts, cancellations, and refunds to a human operator.

Do not configure a workflow to confirm a booking until payment and idempotency handling are implemented.
