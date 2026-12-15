
import logging
import os

from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from faster_whisper import WhisperModel

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="AI Speech-to-Text API",
    description="Free local AI speech recognition using Faster-Whisper.",
    version="1.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "https://voiceai-speech-to-text.vercel.app",
        "https://voiceai-speech-to-text-6nvio7hz5-kavinnilavan9-6750s-projects.vercel.app",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
MAX_FILE_SIZE = 25 * 1024 * 1024

ALLOWED_EXTENSIONS = {
    ".mp3", ".wav", ".m4a", ".mp4",
    ".mpeg", ".mpga", ".ogg", ".flac", ".webm"
}

# Load the English model on CPU.
# The model downloads automatically on first startup.
model = None


@app.on_event("startup")
def load_model():
    global model

    logger.info("Loading Faster-Whisper base.en model...")

    model = WhisperModel(
        "base.en",
        device="cpu",
        compute_type="int8"
    )

    logger.info("Faster-Whisper model loaded successfully!")


@app.get("/")
def home():
    return {
        "message": "AI Speech-to-Text API is running!",
        "status": "success",
        "engine": "Faster-Whisper"
    }


@app.get("/health")
def health_check():
    return {
        "status": "healthy",
        "service": "speech-to-text-backend",
        "engine": "Faster-Whisper"
    }


@app.post("/transcribe")
def transcribe_audio(file: UploadFile = File(...)):
    if model is None:
        raise HTTPException(
            status_code=503,
            detail="Transcription model is not ready."
        )

    if not file.filename:
        raise HTTPException(
            status_code=400,
            detail="Please select an audio file."
        )

    extension = os.path.splitext(file.filename)[1].lower()

    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio format."
        )

    audio_path = None

    try:
        import tempfile

        audio_data = file.file.read(MAX_FILE_SIZE + 1)

        if len(audio_data) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="Audio file must be 25 MB or smaller."
            )

        if not audio_data:
            raise HTTPException(
                status_code=400,
                detail="The uploaded audio file is empty."
            )

        with tempfile.NamedTemporaryFile(
            delete=False,
            suffix=extension
        ) as temp_file:
            temp_file.write(audio_data)
            audio_path = temp_file.name

        segments, info = model.transcribe(
            audio_path,
            beam_size=5
        )

        transcript = " ".join(
            segment.text.strip() for segment in segments
        )

        return {
            "status": "success",
            "filename": file.filename,
            "language": info.language,
            "transcript": transcript
        }

    except HTTPException:
        raise

    except Exception:
        logger.exception("Local transcription failed")
        raise HTTPException(
            status_code=500,
            detail="Unable to transcribe this audio file."
        )

    finally:
        if audio_path and os.path.exists(audio_path):
            os.remove(audio_path)

        file.file.close()
