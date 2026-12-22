# ClassRescue — AI Timetable Disruption Solver

Built for **AIgnite 2026** (ACES, Department of Computer Engineering, JSPM's RSCOE, Pune).

A timetable coordinator types what went wrong in everyday language (for example, *"Patil sir is on leave after 11"* or *"Lab 2 PCs are down today"*). **ClassRescue** understands the disruption, finds affected classes, updates the timetable using a **deterministic backtracking constraint solver**, independently verifies **zero clashes**, explains why each change works, repairs earlier fixes if a follow-up disruption invalidates them, admits honestly when no solution exists, and writes a short **WhatsApp-ready student notice**.

## Key Capabilities

1. **Flexible Everyday-Language Understanding** — Understands paraphrases (`"after 11"`, `"post 11"`, `"from 11 onwards"`, `"today"`, `"11 to 1"`), titles (`"sir"`, `"prof"`), minor typos, multiple entities (`"Lab 1 and Lab 2 are down"`), and restore phrases (`"Patil is back"`). Asks clarifying questions with quick-click options whenever a message is ambiguous or missing a time — never guesses.
2. **Optional Gemini AI Integration** — Click **Parser** in the header to enable live Gemini API parsing (either client-side key in `localStorage` or via `GEMINI_API_KEY` env var on `server.py`). Without a key, the built-in **Smart Local NLP** parser runs 100% locally. Either way, AI only parses intent — it never edits the timetable unchecked.
3. **Lab-Aware Deterministic Solver** — Uses exact backtracking search strictly over the official free-period list. Lab sessions always require a lab (never placed in an ordinary classroom like Room 303). Automatically checks rescheduling to another free period when no matching resource is free in the original slot (toggleable).
4. **Independent Clash Verifier** — Programmatically verifies:
   - No teacher has two classes in the same period
   - No class has two lectures in the same period
   - No room has two classes in the same period
   - All lab sessions are assigned to a lab
   - Only listed free resources and valid time windows are used
5. **Multi-Disruption Chaining & Auto-Repair** — Follow-up disruptions start from the updated timetable, keep valid earlier fixes intact, and explicitly flag & repair any earlier fix that becomes invalid.
6. **Honest No-Solution Handling** — When no free teacher or matching lab exists, clearly names the unfixable class(es) and why, without inventing a teacher or room.
7. **Short Student Notice** — Generates a concise, group-chat ready notice with **Copy Notice** and **Share on WhatsApp** buttons (toggle between *Latest* and *All Changes*).

## Run Locally

Zero `pip` or `npm` installs required:

```bash
python server.py
```

Then open `http://127.0.0.1:8000`.

### Optional: Live Gemini API Mode

```powershell
$env:GEMINI_API_KEY="your_api_key"
python server.py
```

## Deploy (1 Click Static Hosting)

Because the entire app uses pure HTML, CSS, and ES modules (with zero build step), you can deploy directly to:
- **GitHub Pages** (push repo → Settings → Pages → root `/`)
- **Netlify** (drag & drop this folder onto Netlify Drop, or connect repo)
- **Vercel** (import repo with framework preset *Other*)

## Sample Data

Preloaded with **6 lectures** (across `SY-A`, `SY-B`, and `SY-C`) and **8 faculties** (`Patil`, `Kulkarni`, `Joshi`, `Deshmukh`, `Sawant`, `Naik`, `Shinde`, `Bhosale`). Click **Data** in the header to edit lectures, faculties, rooms/labs, and free periods using simple forms — no code or JSON required.
