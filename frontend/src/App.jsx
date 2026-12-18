
import { useEffect, useRef, useState } from "react";
import "./App.css";
import Auth from "./auth";
import { supabase } from "./supabaseClient";

const API_URL = "https://voiceai-speech-to-text.onrender.com";

// Load this user's history from Supabase.
// If the database is empty, migrate their old browser history first.
async function loadHistory(userId) {
  const { data: existingRecords, error: fetchError } = await supabase
    .from("transcripts")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (fetchError) {
    throw fetchError;
  }

  if (existingRecords.length === 0) {
    const key = `voiceai_transcript_history_${userId}`;

    try {
      const oldHistory = JSON.parse(localStorage.getItem(key) || "[]");

      if (oldHistory.length > 0) {
        const recordsToMigrate = oldHistory.map((item) => ({
          user_id: userId,
          filename: item.filename,
          transcript: item.transcript,
          language: item.language || "en",
          created_at: item.date || new Date().toISOString(),
        }));

        const { error: migrationError } = await supabase
          .from("transcripts")
          .insert(recordsToMigrate);

        if (migrationError) {
          throw migrationError;
        }

        localStorage.removeItem(key);
      }
    } catch (migrationError) {
      console.error("History migration error:", migrationError);
      throw migrationError;
    }

    // Fetch again after migration.
    const { data, error } = await supabase
      .from("transcripts")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) {
      throw error;
    }

    return data || [];
  }

  return existingRecords || [];
}

function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [activeTab, setActiveTab] = useState("transcribe");
  const [file, setFile] = useState(null);
  const [recordedFile, setRecordedFile] = useState(null);
  const [transcript, setTranscript] = useState("");
  const [recording, setRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState([]);
  const [selectedHistoryId, setSelectedHistoryId] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const recorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  // Restore the login session and listen for login/logout changes.
  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;

      if (error) {
        console.error("Session error:", error);
      }

      setUser(data.session?.user ?? null);
      setAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;

      setUser(session?.user ?? null);
      setAuthLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  // Load the signed-in user's history from Supabase.
  useEffect(() => {
    let cancelled = false;

    const getHistory = async () => {
      if (!user) {
        setHistory([]);
        setTranscript("");
        setFile(null);
        setRecordedFile(null);
        setSelectedHistoryId(null);
        return;
      }

      setHistoryLoading(true);
      setError("");

      try {
        const records = await loadHistory(user.id);

        if (!cancelled) {
          setHistory(records);
        }
      } catch (err) {
        console.error("Could not load transcript history:", err);

        if (!cancelled) {
          setError("Could not load your transcript history. Please refresh the page.");
        }
      } finally {
        if (!cancelled) {
          setHistoryLoading(false);
        }
      }
    };

    getHistory();

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // Save one new transcript to Supabase.
  const saveHistory = async (item) => {
    if (!user) {
      throw new Error("You must be signed in to save a transcript.");
    }

    const { data, error } = await supabase
      .from("transcripts")
      .insert({
        user_id: user.id,
        filename: item.filename,
        transcript: item.transcript,
        language: item.language || "en",
      })
      .select()
      .single();

    if (error) {
      console.error("Failed to save transcript:", error);
      throw error;
    }

    setHistory((currentHistory) => [data, ...currentHistory]);

    return data;
  };

  const handleFileChange = (event) => {
    setFile(event.target.files?.[0] || null);
    setRecordedFile(null);
    setTranscript("");
    setSelectedHistoryId(null);
    setError("");
    setMessage("");
  };

  // Transcribe the selected audio file or recording.
  const handleTranscribe = async () => {
    if (!file) {
      setError("Please select or record an audio file first.");
      return;
    }

    if (file.size > 25 * 1024 * 1024) {
      setError("Audio file must be 25 MB or smaller.");
      return;
    }

    setIsTranscribing(true);
    setError("");
    setMessage("Transcribing your audio. Please wait...");

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch(`${API_URL}/transcribe`, {
        method: "POST",
        body: formData,
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || "Transcription failed.");
      }

      const newTranscript = data.transcript || "";

      setTranscript(newTranscript);
      setSelectedHistoryId(null);

      try {
        await saveHistory({
          filename: data.filename || file.name,
          transcript: newTranscript,
          language: data.language || "unknown",
        });

        setMessage("Transcription completed and saved to your account!");
      } catch (saveError) {
        console.error("Transcript saving error:", saveError);
        setError(
          "Transcription completed, but the transcript could not be saved to your account. Please try again."
        );
        setMessage("");
      }
    } catch (err) {
      console.error("Transcription error:", err);
      setError(err.message || "Could not connect to the backend.");
      setMessage("");
    } finally {
      setIsTranscribing(false);
    }
  };

  // Start microphone recording.
  const startRecording = async () => {
    setError("");
    setMessage("");
    setRecordedFile(null);
    setFile(null);
    setTranscript("");

    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setError("Audio recording is not supported in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
      });

      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });

        const audioFile = new File(
          [audioBlob],
          "voice-recording.webm",
          { type: audioBlob.type }
        );

        setFile(audioFile);
        setRecordedFile(audioFile);
        setTranscript("");
        setSelectedHistoryId(null);
        setMessage(
          "Recording completed! Click Transcribe Recording below to convert your voice into text."
        );

        stream.getTracks().forEach((track) => track.stop());
      };

      recorder.start();
      setRecording(true);
      setMessage("Recording your voice...");
    } catch (err) {
      console.error("Microphone error:", err);
      setError(
        "Could not access your microphone. Please allow microphone access."
      );
    }
  };

  // Stop microphone recording.
  const stopRecording = () => {
    if (
      recorderRef.current &&
      recorderRef.current.state !== "inactive"
    ) {
      recorderRef.current.stop();
      setRecording(false);
    }
  };

  const openHistoryItem = (item) => {
    setTranscript(item.transcript);
    setSelectedHistoryId(item.id);
    setFile(null);
    setRecordedFile(null);
    setMessage(`Opened transcript: ${item.filename}`);
    setError("");
    setActiveTab("transcribe");
  };

  // Delete the selected transcript from Supabase.
  const deleteHistoryItem = async (id) => {
    if (!user) return;

    const { error } = await supabase
      .from("transcripts")
      .delete()
      .eq("id", id)
      .eq("user_id", user.id);

    if (error) {
      console.error("Could not delete transcript:", error);
      setError("Could not delete this transcript. Please try again.");
      return;
    }

    setHistory((currentHistory) =>
      currentHistory.filter((item) => item.id !== id)
    );

    if (selectedHistoryId === id) {
      setTranscript("");
      setSelectedHistoryId(null);
    }

    setMessage("Transcript deleted successfully.");
    setError("");
  };

  const downloadText = (text, filename) => {
    if (!text) return;

    const blob = new Blob([text], {
      type: "text/plain;charset=utf-8",
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = filename;
    link.click();

    URL.revokeObjectURL(url);
  };

  const downloadTranscript = () => {
    downloadText(transcript, "transcript.txt");
  };

  const handleLogout = async () => {
    setError("");
    setMessage("");

    if (recording) {
      stopRecording();
    }

    const { error } = await supabase.auth.signOut();

    if (error) {
      setError(error.message);
    }
  };

  // Show a loading screen while checking the saved login session.
  if (authLoading) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1>Voice<span>AI</span></h1>
          <p>Checking your login session...</p>
        </div>
      </div>
    );
  }

  // Show the login/signup page if nobody is logged in.
  if (!user) {
    return <Auth onLogin={(signedInUser) => setUser(signedInUser)} />;
  }

  // Show the VoiceAI application after login.
  return (
    <div className="app">
      <aside className="sidebar">
        <h2 className="logo">
          Voice<span>AI</span>
        </h2>

        <p className="sidebar-label">WORKSPACE</p>

        <button
          className={activeTab === "transcribe" ? "nav active" : "nav"}
          onClick={() => setActiveTab("transcribe")}
        >
          🎙️ Transcribe
        </button>

        <button
          className={activeTab === "history" ? "nav active" : "nav"}
          onClick={() => setActiveTab("history")}
        >
          📁 My History ({history.length})
        </button>

        <div className="sidebar-bottom">
          <div className="avatar">
            {user.email?.charAt(0).toUpperCase() || "U"}
          </div>

          <div className="account-info">
            <strong>My Account</strong>
            <small>{user.email}</small>
          </div>

          <button
            className="logout-button"
            onClick={handleLogout}
            title="Sign out"
          >
            Logout
          </button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <span>AI Speech-to-Text</span>
          <span className="status">● System Ready</span>
        </header>

        {activeTab === "transcribe" ? (
          <section className="content">
            <div className="heading">
              <p className="eyebrow">
                YOUR AI TRANSCRIPTION ASSISTANT
              </p>

              <h1>Turn your voice into text.</h1>

              <p>
                Upload an audio file or record your voice to create
                accurate English transcripts.
              </p>
            </div>

            <div className="card">
              <h2>Upload Audio</h2>
              <p>Choose an audio file from your device.</p>

              <label className="upload-area">
                <span className="upload-icon">☁️</span>
                <strong>Click to upload audio</strong>
                <span>
                  MP3, WAV, M4A and other supported formats
                </span>

                <input
                  type="file"
                  accept="audio/*"
                  onChange={handleFileChange}
                  hidden
                />
              </label>

              {file && (
                <p className="file-name">
                  Selected: {file.name}
                </p>
              )}

              <button
                className="primary-button"
                onClick={handleTranscribe}
                disabled={!file || isTranscribing || recording}
              >
                {isTranscribing
                  ? "Transcribing..."
                  : "Transcribe Audio"}
              </button>

              {message && <p role="status">{message}</p>}
              {error && <p role="alert">{error}</p>}
            </div>

            <div className="card">
              <h2>Record Your Voice</h2>
              <p>Record your voice, then transcribe it separately.</p>

              <div className="record-area">
                <div
                  className={
                    recording
                      ? "record-circle recording"
                      : "record-circle"
                  }
                >
                  🎙️
                </div>

                <p>
                  {recording ? "Recording..." : "Ready to record"}
                </p>

                <button
                  className="primary-button"
                  onClick={
                    recording ? stopRecording : startRecording
                  }
                  disabled={isTranscribing}
                >
                  {recording ? "Stop Recording" : "Start Recording"}
                </button>

                {recordedFile && !recording && (
                  <>
                    <p className="file-name">
                      Recording ready: {recordedFile.name}
                    </p>

                    <button
                      className="primary-button"
                      onClick={handleTranscribe}
                      disabled={isTranscribing}
                    >
                      {isTranscribing
                        ? "Transcribing Recording..."
                        : "Transcribe Recording"}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="card">
              <div className="transcript-heading">
                <div>
                  <h2>Transcript</h2>
                  <p>Your converted speech will appear here.</p>
                </div>

                <button
                  className="download-button"
                  onClick={downloadTranscript}
                  disabled={!transcript}
                >
                  Download TXT
                </button>
              </div>

              <textarea
                className="transcript-box"
                placeholder="Your transcription will appear here..."
                value={transcript}
                onChange={(event) => setTranscript(event.target.value)}
              />
            </div>
          </section>
        ) : (
          <section className="content">
            <div className="heading">
              <p className="eyebrow">YOUR WORKSPACE</p>
              <h1>Transcript History</h1>
              <p>Your previously saved transcripts appear here.</p>
            </div>

            {historyLoading ? (
              <div className="card">
                <p>Loading your transcript history...</p>
              </div>
            ) : history.length === 0 ? (
              <div className="card empty-history">
                <span>📂</span>
                <h2>No transcripts yet</h2>
                <p>
                  Start transcribing audio to build your history.
                </p>

                <button
                  className="primary-button"
                  onClick={() => setActiveTab("transcribe")}
                >
                  Start Transcribing
                </button>
              </div>
            ) : (
              <div className="history-list">
                {history.map((item) => (
                  <div className="card history-item" key={item.id}>
                    <div>
                      <h2>{item.filename}</h2>

                      <p>
                        {new Date(item.created_at).toLocaleString()}
                        {" · "}
                        Language: {item.language}
                      </p>

                      <p className="history-preview">
                        {item.transcript.slice(0, 160)}
                        {item.transcript.length > 160 ? "..." : ""}
                      </p>
                    </div>

                    <div className="history-actions">
                      <button
                        className="primary-button"
                        onClick={() => openHistoryItem(item)}
                      >
                        Open
                      </button>

                      <button
                        className="download-button"
                        onClick={() =>
                          downloadText(item.transcript, "transcript.txt")
                        }
                      >
                        Download
                      </button>

                      <button
                        className="download-button"
                        onClick={() => deleteHistoryItem(item.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
