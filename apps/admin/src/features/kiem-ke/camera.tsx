'use client';
import { useEffect, useRef, useState } from 'react';
import styles from './kiem-ke.module.css';

interface Detector { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> }
type DetectorClass = new () => Detector;
const detectorClass = () => (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;

/** Quét mã vạch bằng camera điện thoại, trên trình duyệt có BarcodeDetector. Không có thì không hiện gì. */
export function Camera({ onCode }: { onCode: (code: string) => void }) {
  const [supported, setSupported] = useState(false);
  const [on, setOn] = useState(false);
  const [problem, setProblem] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  report.current = onCode;
  useEffect(() => setSupported(Boolean(detectorClass() && navigator.mediaDevices)), []);

  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    // Camera còn nhìn thấy cuốn đó thì không ghi lại liên tục.
    let last = { code: '', at: 0 };
    (async () => {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (stopped || !video.current) return stream.getTracks().forEach((track) => track.stop());
      video.current.srcObject = stream;
      await video.current.play();
      const detector = new (detectorClass()!)();
      const look = async () => {
        const [found] = await detector.detect(video.current!).catch(() => []);
        if (stopped) return;
        const code = found?.rawValue.trim();
        if (code && (code !== last.code || Date.now() - last.at > 4000)) report.current(code);
        if (code) last = { code, at: Date.now() };
        timer = window.setTimeout(look, 250);
      };
      await look();
    })().catch(() => {
      setProblem('Không mở được camera. Hãy cho phép trình duyệt dùng camera.');
      setOn(false);
    });
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [on]);

  if (!supported) return null;
  return (
    <div>
      <button type="button" onClick={() => { setProblem(''); setOn(!on); }}>{on ? 'Tắt camera' : 'Quét bằng camera'}</button>
      {on && <video ref={video} className={styles.video} muted playsInline aria-label="Hình từ camera" />}
      {problem && <p className="bad" role="alert">{problem}</p>}
    </div>
  );
}
