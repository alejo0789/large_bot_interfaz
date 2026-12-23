/**
 * Browser-side Whisper audio transcription using @huggingface/transformers.
 * Lazy-loads the model only when the user clicks "Transcribir audio",
 * caches the model in browser Cache Storage, and decodes audio silently via AudioContext.
 */

let transcriberPromise = null;

async function decodeAudioTo16kMono(audioUrl) {
    const response = await fetch(audioUrl);
    if (!response.ok) {
        throw new Error(`No se pudo descargar el audio (${response.status})`);
    }
    const arrayBuffer = await response.arrayBuffer();

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
        throw new Error('Tu navegador no soporta decodificación de audio (AudioContext)');
    }

    const audioCtx = new AudioCtx({ sampleRate: 16000 });
    try {
        const decoded = await audioCtx.decodeAudioData(arrayBuffer);
        const targetRate = 16000;

        if (decoded.sampleRate === targetRate && decoded.numberOfChannels === 1) {
            return decoded.getChannelData(0);
        }

        // Resample and mix down to mono 16kHz using OfflineAudioContext
        const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
        const offlineCtx = new OfflineAudioContext(1, frameCount, targetRate);
        const source = offlineCtx.createBufferSource();
        source.buffer = decoded;
        source.connect(offlineCtx.destination);
        source.start(0);
        const rendered = await offlineCtx.startRendering();
        return rendered.getChannelData(0);
    } finally {
        audioCtx.close().catch(() => {});
    }
}

async function getTranscriber(onProgress) {
    if (!transcriberPromise) {
        transcriberPromise = (async () => {
            const { pipeline, env } = await import('@huggingface/transformers');
            env.allowLocalModels = false;
            const hasWebGpu = typeof navigator !== 'undefined' && Boolean(navigator.gpu);
            const progressCb = (info) => {
                if (onProgress && info?.status === 'progress' && typeof info.progress === 'number') {
                    onProgress(Math.round(info.progress));
                }
            };

            if (hasWebGpu) {
                try {
                    return await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', {
                        device: 'webgpu',
                        dtype: {
                            encoder_model: 'fp32',
                            decoder_model_merged: 'q4'
                        },
                        progress_callback: progressCb
                    });
                } catch (gpuErr) {
                    console.warn('WebGPU Whisper fallback to WASM:', gpuErr);
                }
            }

            return await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base', {
                device: 'wasm',
                dtype: 'q8',
                progress_callback: progressCb
            });
        })().catch((err) => {
            transcriberPromise = null;
            throw err;
        });
    }
    return transcriberPromise;
}

export async function transcribeAudioInBrowser(audioUrl, onProgress) {
    if (!audioUrl) {
        throw new Error('No hay URL de audio para transcribir');
    }

    const [audioData, transcriber] = await Promise.all([
        decodeAudioTo16kMono(audioUrl),
        getTranscriber(onProgress)
    ]);

    const output = await transcriber(audioData, {
        language: 'spanish',
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5
    });

    const text = String(output?.text || '').trim();
    if (!text) {
        throw new Error('No se detectó voz clara en el audio');
    }
    return text;
}
