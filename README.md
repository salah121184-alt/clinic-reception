# Clinic reception — Dr Mohamed Salah

- `docs/` — «الاستقبال»: the secretary's booking page (static, Supabase JS, served by GitHub Pages).
- `supabase/migrations/` — database schema with Row Level Security.
- `supabase/functions/` — WhatsApp assistant (180 WhatsApp webhook → Claude) — coming next.

No patient data and no secret keys live in this repo. `docs/config.js` holds only the public Supabase URL and publishable key.
