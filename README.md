# Astakrobaten Website

Offizielle Website des **Astakrobaten Minecraft-Netzwerks** (`astakrobaten.cc`) inklusive Node.js-Server, Live-Discord-Status-Integration und Event-Seiten.

## Struktur
- **`src/`** – Node.js Webserver (`server.js`) & Discord-Status-Integration (`discord-status.js`)
- **`minecraft-site/`** – Haupt-Website (`index.html`, `about.html`, `members.html`, `galerie.html`, `rules.html`, `contact.html`, `astattack/`, CSS/JS & Assets)
- **`wichteln/`** – Separates Wichteln-Event-Modul

## Installation & Start

```bash
npm install
npm start
```

Optional für den Live-Discord-Status die Umgebungsvariable `DISCORD_BOT_TOKEN` setzen (z. B. über `.env`).

*(Hinweis: Große Welt-Archive wie `Astattack-Welt.zip` sind aufgrund des GitHub-100-MB-Limits nicht im Repository enthalten.)*
