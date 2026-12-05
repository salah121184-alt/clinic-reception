# Clinic reception — Dr Mohamed Salah

- `web/` — «الاستقبال»: the secretary's booking page (static, Supabase JS).
- `supabase/migrations/` — database schema with Row Level Security.
- `supabase/functions/` — WhatsApp assistant (180 WhatsApp webhook → Claude) — coming next.

No patient data and no secret keys live in this repo. `web/config.js` holds only the public Supabase URL and publishable key.
