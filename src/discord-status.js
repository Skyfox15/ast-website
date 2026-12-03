const TARGET_IDS = {
  The_Pandora07: '950809951402610759',
  Skyfox2: '837664312977653849',
  HerrPlanet: '659459599317073940',
  MFB_Kris: '958768074075570268',
  SpeziKasten: '846079863148249118',
  Alelx_: '698085078412165151',
  Kobix: '1188805546049015880',
  Icerice9: '965512624190136350',
  Shinoby_qp: '1243873178066092082',
  Justen187: '1037827807469916241'
};

const ONLINE_USERS = new Map();
for (const username of Object.keys(TARGET_IDS)) {
  ONLINE_USERS.set(username, 'offline');
}

const USER_ID_TO_NAME = Object.fromEntries(
  Object.entries(TARGET_IDS).map(([name, id]) => [id, name])
);

let client = null;
let trackingStarted = false;
let statusInterval = null;

function getDiscordStatuses() {
  return Object.fromEntries(ONLINE_USERS);
}

function getConfiguredGuildId() {
  const rawGuildId = String(process.env.DISCORD_GUILD_ID || '').trim();
  if (!rawGuildId) {
    return '';
  }

  if (!/^\d{17,20}$/.test(rawGuildId)) {
    console.warn(
      `[discord] DISCORD_GUILD_ID ist ungueltig ("${rawGuildId}"). Ignoriere Wert und nutze Fallback-Guild.`
    );
    return '';
  }

  return rawGuildId;
}

async function resolveGuild() {
  if (!client) {
    return null;
  }

  const guildId = getConfiguredGuildId();

  if (guildId) {
    try {
      return client.guilds.cache.get(guildId) || (await client.guilds.fetch(guildId));
    } catch (error) {
      console.error('[discord] Konnte Guild per DISCORD_GUILD_ID nicht laden:', error.message);
      // Fallback below
    }
  }

  const cachedGuild = client.guilds.cache.first();
  if (cachedGuild) {
    return cachedGuild;
  }

  try {
    const fetchedGuilds = await client.guilds.fetch();
    const firstGuild = fetchedGuilds.first();
    if (!firstGuild) {
      return null;
    }

    return client.guilds.cache.get(firstGuild.id) || (await client.guilds.fetch(firstGuild.id));
  } catch (error) {
    console.error('[discord] Guild-Fallback fehlgeschlagen:', error.message);
    return null;
  }
}

function refreshStatusesFromGuildCache(guild) {
  if (!guild) {
    return;
  }

  for (const [username, id] of Object.entries(TARGET_IDS)) {
    const member = guild.members.cache.get(id);
    const status = member?.presence?.status ?? 'offline';
    ONLINE_USERS.set(username, status);
  }
}

async function startDiscordStatusTracking() {
  if (trackingStarted) {
    return;
  }

  trackingStarted = true;

  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) {
    console.warn('[discord] DISCORD_BOT_TOKEN fehlt. /status liefert offline Standardwerte.');
    return;
  }

  let Client;
  let GatewayIntentBits;
  try {
    ({ Client, GatewayIntentBits } = require('discord.js'));
  } catch (error) {
    console.warn('[discord] discord.js ist nicht installiert. Die Website läuft ohne Live-Status.');
    return;
  }

  client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildMembers
    ]
  });

  client.once('clientReady', async () => {
    console.log(`[discord] Bot online als ${client.user.tag}`);

    const guild = await resolveGuild();
    if (!guild) {
      console.warn('[discord] Keine Guild gefunden. Setze DISCORD_GUILD_ID, falls noetig.');
      return;
    }

    // Fetch only our tracked users once, then keep statuses from cache/events.
    try {
      await guild.members.fetch({
        user: Object.values(TARGET_IDS),
        withPresences: true
      });
    } catch (error) {
      console.warn(
        '[discord] Initiales members.fetch (selektiv) fehlgeschlagen, nutze Cache/Event-Updates:',
        error.message
      );
    }

    refreshStatusesFromGuildCache(guild);

    client.on('presenceUpdate', (_oldPresence, newPresence) => {
      if (!newPresence?.guild || newPresence.guild.id !== guild.id) {
        return;
      }

      const userId = newPresence.userId || newPresence.user?.id;
      const trackedName = USER_ID_TO_NAME[userId];
      if (!trackedName) {
        return;
      }

      ONLINE_USERS.set(trackedName, newPresence.status || 'offline');
    });

    client.on('guildMemberRemove', (member) => {
      if (!member?.guild || member.guild.id !== guild.id) {
        return;
      }

      const trackedName = USER_ID_TO_NAME[member.id];
      if (trackedName) {
        ONLINE_USERS.set(trackedName, 'offline');
      }
    });

    // No repeated gateway fetches here (avoids opcode 8 rate limits).
    const intervalMs = Number(process.env.DISCORD_STATUS_INTERVAL_MS) || 60000;
    statusInterval = setInterval(() => {
      refreshStatusesFromGuildCache(guild);
    }, intervalMs);
  });

  client.on('error', (error) => {
    console.error('[discord] Client Error:', error.message);
  });

  client.on('shardError', (error) => {
    console.error('[discord] Shard Error:', error.message);
  });

  try {
    await client.login(token);
  } catch (error) {
    console.error('[discord] Login fehlgeschlagen:', error.message);
  }
}

module.exports = {
  getDiscordStatuses,
  startDiscordStatusTracking
};
