import { useMemo, useState } from "react";

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:3001";

function sanitizeFilename(name) {
  return String(name || "audio")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "audio";
}

export default function App() {
  const [url, setUrl] = useState("");
  const [playlist, setPlaylist] = useState([]);
  const [status, setStatus] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const canDownload = useMemo(
    () => playlist.length > 0 && !isDownloading,
    [playlist.length, isDownloading]
  );

  async function handleAddSong(event) {
    event.preventDefault();

    const trimmedUrl = url.trim();

    if (!trimmedUrl) {
      setStatus("Cole uma URL do YouTube antes de adicionar.");
      return;
    }

    try {
      setIsLoading(true);
      setStatus("Buscando informacoes da musica...");

      const response = await fetch(`${API_BASE_URL}/api/info`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url: trimmedUrl }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Nao foi possivel adicionar essa musica.");
      }

      const alreadyExists = playlist.some((song) => song.id === data.id);

      if (alreadyExists) {
        setStatus("Essa musica ja esta na playlist.");
        return;
      }

      setPlaylist((currentPlaylist) => [...currentPlaylist, data]);

      setUrl("");
      setStatus("Musica adicionada com sucesso.");
    } catch (error) {
      setStatus(error.message);
    } finally {
      setIsLoading(false);
    }
  }

  function handleRemoveSong(id) {
    setPlaylist((currentPlaylist) => currentPlaylist.filter((song) => song.id !== id));
  }

  async function downloadSong(song) {
    const downloadUrl = new URL(`${API_BASE_URL}/api/download`);
    downloadUrl.searchParams.set("id", song.id);

    const response = await fetch(downloadUrl.toString());

    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(error?.error || `Falha ao baixar: ${song.title}`);
    }

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = objectUrl;
    link.download = `${sanitizeFilename(song.title)}.mp3`;
    link.style.display = "none";

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  async function handleDownloadPlaylist() {
    if (!canDownload) {
      return;
    }

    setIsDownloading(true);
    setStatus("Iniciando downloads em sequencia...");

    try {
      for (let index = 0; index < playlist.length; index += 1) {
        const song = playlist[index];
        setStatus(`Baixando ${index + 1}/${playlist.length}: ${song.title}`);
        await downloadSong(song);
      }

      setStatus("Downloads enviados para o navegador.");
    } catch (error) {
      setStatus(error.message || "Nao foi possivel concluir os downloads.");
    } finally {
      setIsDownloading(false);
    }
  }

  return (
    <main className="app-shell">
      <section className="hero">
        <p className="eyebrow">Donwloader de música do niggers</p>
        <h1>Só colocar a URL do Youtube embaixo.</h1>
      </section>

      <form className="add-form" onSubmit={handleAddSong}>
        <input
          aria-label="URL do YouTube"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="Cole a URL do YouTube aqui"
          disabled={isLoading || isDownloading}
        />
        <button type="submit" disabled={isLoading || isDownloading}>
          {isLoading ? "Adicionando..." : "+ Adicionar"}
        </button>
      </form>

      {status && <p className="status">{status}</p>}

      <section className="playlist-section" aria-live="polite">
        <div className="playlist-header">
          <h2>Playlist</h2>
          <span>{playlist.length} musica{playlist.length === 1 ? "" : "s"}</span>
        </div>

        {playlist.length === 0 ? (
          <div className="empty-state">
            <p>Nenhuma musica adicionada ainda.</p>
          </div>
        ) : (
          <ul className="playlist">
            {playlist.map((song) => (
              <li className="song-card" key={song.id}>
                <img src={song.thumbnail} alt="" loading="lazy" />
                <div className="song-info">
                  <h3>{song.title}</h3>
                  <a href={song.url} target="_blank" rel="noreferrer">
                    Abrir no YouTube
                  </a>
                </div>
                <button
                  className="remove-button"
                  type="button"
                  onClick={() => handleRemoveSong(song.id)}
                  disabled={isDownloading}
                >
                  Remover
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <button
        className="download-button"
        type="button"
        onClick={handleDownloadPlaylist}
        disabled={!canDownload}
      >
        {isDownloading ? "Baixando..." : "📥 Baixar Playlist"}
      </button>
    </main>
  );
}
