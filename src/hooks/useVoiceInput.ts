import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

interface UseVoiceInputOptions {
  onTranscript: (finalText: string) => void;
  onInterim?: (interimText: string) => void;
  onError?: (message: string) => void;
  lang?: string;
}

/**
 * Pure local browser Web Speech API voice input hook (iOS Safari + Chrome + Edge).
 * Zero external dependencies, works natively over HTTPS.
 */
export function useVoiceInput({
  onTranscript,
  onInterim,
  onError,
  lang = 'zh-CN',
}: UseVoiceInputOptions) {
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const callbacksRef = useRef({ onTranscript, onInterim, onError });
  callbacksRef.current = { onTranscript, onInterim, onError };

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    try {
      rec?.stop();
    } catch {
      // ignore
    }
    setListening(false);
    callbacksRef.current.onInterim?.('');
  }, []);

  const toggle = useCallback(() => {
    if (listening) {
      stop();
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      callbacksRef.current.onError?.(
        '当前浏览器暂不支持网页语音识别，请使用 Safari / Chrome 或键盘自带听写',
      );
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = lang;
      rec.continuous = false;
      rec.interimResults = true;

      rec.onresult = (event) => {
        if (recognitionRef.current !== rec) return;
        let finalStr = '';
        let interimStr = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res[0]?.transcript ?? '';
          if (res.isFinal) {
            finalStr += text;
          } else {
            interimStr += text;
          }
        }
        if (interimStr) {
          callbacksRef.current.onInterim?.(interimStr);
        }
        if (finalStr.trim()) {
          callbacksRef.current.onInterim?.('');
          callbacksRef.current.onTranscript(finalStr.trim());
        }
      };

      rec.onerror = (ev) => {
        if (recognitionRef.current !== rec) return;
        recognitionRef.current = null;
        setListening(false);
        callbacksRef.current.onInterim?.('');
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          callbacksRef.current.onError?.('未获得麦克风权限，请在浏览器设置中允许访问麦克风');
        } else if (ev.error === 'no-speech') {
          callbacksRef.current.onError?.('未检测到语音输入，请重试');
        } else if (ev.error !== 'aborted') {
          callbacksRef.current.onError?.(`语音识别异常（${ev.error}），需在 HTTPS 环境下使用`);
        }
      };

      rec.onend = () => {
        if (recognitionRef.current !== rec) return;
        recognitionRef.current = null;
        setListening(false);
        callbacksRef.current.onInterim?.('');
      };

      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      callbacksRef.current.onError?.('启动语音输入失败，请确认当前为 HTTPS 页面');
    }
  }, [lang, listening, stop]);

  useEffect(() => {
    return () => {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  return {
    listening,
    toggle,
    stop,
    supported: getSpeechRecognitionCtor() !== null,
  };
}
