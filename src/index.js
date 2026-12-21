/**
 * StreamVibe Cloudflare Worker
 * Menyediakan endpoint proxy ringan untuk YouTube Data API v3
 * agar API Key / Secret tetap aman di sisi server.
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "*";
    const allowedOrigin = env.ALLOWED_ORIGIN === "*" ? origin : env.ALLOWED_ORIGIN;

    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    // Tangani preflight CORS
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }


    // Admin login: password tetap berada di Cloudflare Secret, bukan di browser.
    if (url.pathname === "/api/admin/login" && request.method === "POST") {
      if (!env.ADMIN_PASSWORD) return jsonResponse({ error: "ADMIN_PASSWORD belum dipasang sebagai Cloudflare Secret." }, 503, corsHeaders);
      try {
        const body = await request.json();
        if (typeof body.password !== "string" || body.password.length > 256 || body.password !== env.ADMIN_PASSWORD) {
          return jsonResponse({ error: "Password admin tidak benar." }, 401, corsHeaders);
        }
        const token = await createAdminToken(env.ADMIN_PASSWORD);
        return jsonResponse({ ok: true, token, expiresIn: 43200 }, 200, corsHeaders);
      } catch (_) {
        return jsonResponse({ error: "Permintaan login tidak valid." }, 400, corsHeaders);
      }
    }

    if (url.pathname === "/api/admin/verify" && request.method === "GET") {
      const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const valid = env.ADMIN_PASSWORD && await verifyAdminToken(token, env.ADMIN_PASSWORD);
      return jsonResponse({ ok: Boolean(valid) }, valid ? 200 : 401, corsHeaders);
    }

    // Endpoint 1: Trending Musik YouTube
    if (url.pathname === "/api/yt-trending") {
      if (!env.YOUTUBE_API_KEY) {
        return jsonResponse({ error: "YOUTUBE_API_KEY belum diatur di Secrets." }, 500, corsHeaders);
      }

      const region = url.searchParams.get("region") || env.DEFAULT_REGION || "ID";
      const ytUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet&chart=mostPopular&videoCategoryId=10&regionCode=${encodeURIComponent(region)}&maxResults=12&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`;

      try {
        const res = await fetch(ytUrl);
        const data = await res.json();
        return jsonResponse(data, res.status, corsHeaders);
      } catch (err) {
        return jsonResponse({ error: "Gagal menghubungi YouTube API." }, 502, corsHeaders);
      }
    }

    // Endpoint 2: Pencarian YouTube
    if (url.pathname === "/api/yt-search") {
      if (!env.YOUTUBE_API_KEY) {
        return jsonResponse({ error: "YOUTUBE_API_KEY belum diatur di Secrets." }, 500, corsHeaders);
      }

      const q = (url.searchParams.get("q") || "").trim();
      if (!q) {
        return jsonResponse({ error: "Parameter q wajib diisi." }, 400, corsHeaders);
      }

      const ytUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=10&q=${encodeURIComponent(q)}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`;

      try {
        const res = await fetch(ytUrl);
        const data = await res.json();
        return jsonResponse(data, res.status, corsHeaders);
      } catch (err) {
        return jsonResponse({ error: "Gagal melakukan pencarian YouTube." }, 502, corsHeaders);
      }
    }


    // Lagu dari channel YouTube yang dipilih pemilik website.
    if (url.pathname === "/api/channel-music") {
      if (!env.YOUTUBE_API_KEY) return jsonResponse({ error: "YOUTUBE_API_KEY belum diatur." }, 500, corsHeaders);
      const channels = [
        { key: "rockersenja", name: "Rocker Senja", handle: "@Rockersenja" },
        { key: "denska69", name: "DENSKA69", handle: "@DENSKA69" },
        { key: "lambedowerremix", name: "Lambe Dower Remix", handle: "@lambedowerremix" },
        { key: "purbalinkmedia", name: "Purbalink Media", handle: "@purbalinkmedia" },
        { key: "channel-ucsikx", name: "Musik Pilihan", id: "UCSikx6liDC7T2FiPckvyVyw" },
        { key: "channel-uclzi", name: "Musik Pilihan", id: "UCLziHl5a6cz8WzdyBahw0zw" },
        { key: "langitmusic90fm", name: "Langit Music 90FM", handle: "@LangitMusic90FM" }
      ];
      const parseDuration = (iso) => {
        const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
        return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0;
      };
      const getJson = async (endpointUrl) => {
        const response = await fetch(endpointUrl);
        const body = await response.json();
        if (!response.ok || body.error) throw new Error(body.error?.message || "YouTube API request failed");
        return body;
      };
      try {
        const groups = await Promise.all(channels.map(async (channel) => {
          try {
            const lookup = channel.id
              ? `id=${encodeURIComponent(channel.id)}`
              : `forHandle=${encodeURIComponent(channel.handle)}`;
            const channelData = await getJson(`https://www.googleapis.com/youtube/v3/channels?part=contentDetails,snippet&${lookup}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`);
            const channelItem = channelData.items?.[0];
            if (!channelItem) return { ...channel, items: [] };
            const uploads = channelItem.contentDetails.relatedPlaylists.uploads;
            const playlist = await getJson(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${encodeURIComponent(uploads)}&maxResults=15&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`);
            const ids = (playlist.items || []).map(item => item.snippet?.resourceId?.videoId).filter(Boolean);
            if (!ids.length) return { ...channel, items: [] };
            const details = await getJson(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails,snippet&id=${ids.join(",")}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`);
            const items = (details.items || []).map(video => ({
              id: video.id,
              source: "youtube",
              title: video.snippet.title,
              artist: video.snippet.channelTitle,
              cover: video.snippet.thumbnails?.high?.url || video.snippet.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
              duration: parseDuration(video.contentDetails.duration),
              channelKey: channel.key
            }));
            return { ...channel, name: channelItem.snippet?.title || channel.name, items };
          } catch (channelError) {
            return { ...channel, items: [], error: channelError.message || "Channel tidak dapat dimuat." };
          }
        }));
        const longTracks = (groups.find(group => group.key === "langitmusic90fm")?.items || []).filter(track => track.duration >= 1200);
        const allItems = groups.flatMap(group => group.items);
        return jsonResponse({ ok: true, groups, longTracks, allItems }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ error: err.message || "Gagal memuat video channel YouTube." }, 502, corsHeaders);
      }
    }

    // Endpoint 3: Health Check / Status Konfigurasi
    if (url.pathname === "/api/status") {
      return jsonResponse({
        ok: true,
        region: env.DEFAULT_REGION || "ID",
        hasYoutubeKey: Boolean(env.YOUTUBE_API_KEY),
      }, 200, corsHeaders);
    }


    // Beranda terbaru diambil dari file index.html di repository publik.
    // Static assets lain tetap disajikan melalui binding ASSETS.
    if (url.pathname === "/" || url.pathname === "/index.html") {
      try {
        const page = await fetch("https://raw.githubusercontent.com/devrandas/STREAMVIBE/main/index.html", {
          headers: { "Cache-Control": "no-cache" }
        });
        if (!page.ok) throw new Error("Gagal mengambil halaman beranda.");
        return new Response(page.body, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store"
          }
        });
      } catch (err) {
        return new Response("STREAMVIBE sedang memuat ulang beranda. Silakan coba beberapa saat lagi.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return jsonResponse({ error: "Endpoint tidak ditemukan." }, 404, corsHeaders);
  },
};


async function createAdminToken(secret) {
  const payload = base64UrlEncode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 43200, scope: "admin" }));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return payload + "." + base64UrlEncode(new Uint8Array(signature));
}

async function verifyAdminToken(token, secret) {
  try {
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return false;
    const data = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload)));
    if (data.scope !== "admin" || !Number.isFinite(data.exp) || data.exp < Math.floor(Date.now() / 1000)) return false;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    return await crypto.subtle.verify("HMAC", key, base64UrlDecode(signature), new TextEncoder().encode(payload));
  } catch (_) { return false; }
}

function base64UrlEncode(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}
