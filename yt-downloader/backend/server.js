const express = require("express");
const cors = require("cors");
const ytdl = require("@distube/ytdl-core");
const { spawn } = require("node:child_process");
const ffmpegPath = require("ffmpeg-static");
const { YT_DLP_BIN_PATH } = require("@choewy/yt-dlp");

const app = express();
const PORT = process.env.PORT || 3001;
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "*";

app.use(
  cors({
    origin: FRONTEND_ORIGIN,
    exposedHeaders: ["Content-Disposition"],
  })
);
app.use(express.json({ limit: "32kb" }));

function getYoutubeUrl(input) {
  if (!input || typeof input !== "string") {
    return null;
  }

  const value = input.trim();

  if (ytdl.validateID(value)) {
    return `https://www.youtube.com/watch?v=${value}`;
  }

  if (ytdl.validateURL(value)) {
    return value;
  }

  return null;
}

function sanitizeFilename(name) {
  return String(name || "audio")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "audio";
}

function buildContentDisposition(filename) {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback}.mp3"; filename*=UTF-8''${encoded}.mp3`;
}

function getBestThumbnail(thumbnails = []) {
  return thumbnails.length ? thumbnails[thumbnails.length - 1].url : "";
}

function captureStderr(stream) {
  let output = "";

  stream?.on("data", (chunk) => {
    output = `${output}${chunk.toString()}`.slice(-4000);
  });

  return () => output.trim();
}

function runYtDlpJson(videoUrl) {
  return new Promise((resolve, reject) => {
    const process = spawn(
      YT_DLP_BIN_PATH,
      [
        "--dump-single-json",
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        "--no-progress",
        videoUrl,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    const stdout = [];
    const getStderr = captureStderr(process.stderr);

    process.stdout.on("data", (chunk) => stdout.push(chunk));

    process.on("error", reject);
    process.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(getStderr() || `yt-dlp finalizou com codigo ${code}.`));
        return;
      }

      try {
        resolve(JSON.parse(Buffer.concat(stdout).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function getVideoMetadata(videoUrl) {
  try {
    const info = await ytdl.getBasicInfo(videoUrl);
    const details = info.videoDetails;

    return {
      id: details.videoId,
      title: details.title,
      thumbnail: getBestThumbnail(details.thumbnails),
      url: `https://www.youtube.com/watch?v=${details.videoId}`,
    };
  } catch (error) {
    console.warn("Fallback de metadados via yt-dlp:", error.message);
  }

  const metadata = await runYtDlpJson(videoUrl);
  const videoId = metadata.id || ytdl.getURLVideoID(videoUrl);

  return {
    id: videoId,
    title: metadata.title || "audio",
    thumbnail: getBestThumbnail(metadata.thumbnails),
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/info", async (req, res) => {
  try {
    const videoUrl = getYoutubeUrl(req.body?.url);

    if (!videoUrl) {
      return res.status(400).json({ error: "URL do YouTube invalida." });
    }

    // Metadados apenas: nao inicia download do audio/video.
    return res.json(await getVideoMetadata(videoUrl));
  } catch (error) {
    console.error("Erro em /api/info:", error.message);
    return res.status(500).json({
      error: "Nao foi possivel obter os metadados do video.",
    });
  }
});

app.get("/api/download", async (req, res) => {
  let ytDlpProcess;
  let ffmpegProcess;
  let downloadFailed = false;

  try {
    const videoUrl = getYoutubeUrl(req.query.url || req.query.id);

    if (!videoUrl) {
      return res.status(400).json({ error: "Informe um id ou URL valida do YouTube." });
    }

    const metadata = await getVideoMetadata(videoUrl);
    const title = sanitizeFilename(metadata.title);

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Disposition", buildContentDisposition(title));
    res.setHeader("Cache-Control", "no-store");

    ytDlpProcess = spawn(
      YT_DLP_BIN_PATH,
      [
        "--no-playlist",
        "--no-warnings",
        "--no-progress",
        "--retries",
        "3",
        "--fragment-retries",
        "3",
        "-f",
        "bestaudio/best",
        "-o",
        "-",
        videoUrl,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    ffmpegProcess = spawn(
      ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-vn",
        "-acodec",
        "libmp3lame",
        "-b:a",
        "128k",
        "-ac",
        "2",
        "-f",
        "mp3",
        "pipe:1",
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
      }
    );

    const getYtDlpStderr = captureStderr(ytDlpProcess.stderr);
    const getFfmpegStderr = captureStderr(ffmpegProcess.stderr);

    function failDownload(message, error) {
      if (downloadFailed || res.writableEnded) {
        return;
      }

      downloadFailed = true;
      const details = error?.message || error || message;
      console.error(`${message}:`, details);

      ytDlpProcess?.kill("SIGKILL");
      ffmpegProcess?.kill("SIGKILL");

      if (!res.headersSent) {
        res.removeHeader("Content-Type");
        res.removeHeader("Content-Disposition");
        return res.status(500).json({ error: message });
      }

      return res.destroy(error instanceof Error ? error : new Error(message));
    }

    ytDlpProcess.stdout.pipe(ffmpegProcess.stdin);
    ffmpegProcess.stdout.pipe(res);

    ytDlpProcess.on("error", (error) => {
      failDownload("Falha ao iniciar o yt-dlp.", error);
    });

    ytDlpProcess.on("close", (code) => {
      if (code) {
        ffmpegProcess.stdin.destroy();
        failDownload("Falha ao baixar o audio.", new Error(getYtDlpStderr()));
      }
    });

    ffmpegProcess.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") {
        console.error("Erro na entrada do ffmpeg:", error.message);
      }
    });

    ffmpegProcess.on("error", (error) => {
      failDownload("Falha ao iniciar a conversao.", error);
    });

    ffmpegProcess.on("close", (code) => {
      if (code && !downloadFailed && !res.writableEnded) {
        failDownload("Falha ao converter o audio.", new Error(getFfmpegStderr()));
      }
    });

    req.on("close", () => {
      if (!res.writableEnded) {
        ytDlpProcess?.kill("SIGKILL");
        ffmpegProcess?.kill("SIGKILL");
      }
    });
  } catch (error) {
    console.error("Erro em /api/download:", error.message);

    if (!res.headersSent) {
      return res.status(500).json({
        error: "Nao foi possivel iniciar o download.",
      });
    }

    return res.destroy(error);
  }
});

app.listen(PORT, () => {
  console.log(`Backend rodando em http://localhost:${PORT}`);
});
