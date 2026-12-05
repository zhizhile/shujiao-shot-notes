import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ type: 'progress', message: '正在加载语音模型…' });
    const transcribe = await pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', { dtype: 'q8', device: 'wasm' });
    self.postMessage({ type: 'progress', message: '正在识别文案…' });
    const result = await transcribe(data, { chunk_length_s: 25, stride_length_s: 4, return_timestamps: 'word', task: 'transcribe', language: 'zh' });
    self.postMessage({ type: 'result', chunks: result.chunks ?? [] });
  } catch {
    self.postMessage({ type: 'error', message: '文案识别失败' });
  }
};
