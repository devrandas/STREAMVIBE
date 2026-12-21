/**
 * StreamVibe Cloudflare Worker
 * Menyediakan endpoint proxy ringan untuk YouTube Data API v3 & MusicAPI
 * agar API Key / Secret tetap aman di sisi server.
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "*";
    const allowedOrigin = env.ALLOWED_ORIGIN === "*" ? origin : env.ALLOWED_ORIGIN;

    const corsHeaders = {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    // Tangani preflight CORS
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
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

    // Endpoint 3: Health Check / Status Konfigurasi
    if (url.pathname === "/api/status") {
      return jsonResponse({
        ok: true,
        region: env.DEFAULT_REGION || "ID",
        hasYoutubeKey: Boolean(env.YOUTUBE_API_KEY),
        hasMusicApiSecret: Boolean(env.MUSICAPI_SECRET),
      }, 200, corsHeaders);
    }

    return jsonResponse({ error: "Endpoint tidak ditemukan." }, 404, corsHeaders);
  },
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}
