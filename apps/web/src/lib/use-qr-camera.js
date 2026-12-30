import jsQR from 'jsqr';
import { useEffect, useRef, useState } from 'react';

const SCAN_EVERY_MS = 150;

/**
 * Reads QR codes from the camera while active. Safari and Firefox cannot read
 * them on their own, so each frame is decoded here.
 * @param {{ active: boolean, onCode: (text: string) => void }} options
 * @returns {{ videoRef: object, problem: string | null }}
 */
export function useQrCamera({ active, onCode }) {
  const videoRef = useRef(null);
  const onCodeRef = useRef(onCode);
  const [problem, setProblem] = useState(null);
  useEffect(() => {
    onCodeRef.current = onCode;
  });

  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    let stream;
    let timer;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });

    function scan() {
      const video = videoRef.current;
      if (stopped || !video) return;
      if (video.videoWidth > 0) {
        // Half a megapixel is plenty for a QR code and keeps cheap phones fast.
        const scale = Math.min(1, 800 / video.videoWidth);
        canvas.width = video.videoWidth * scale;
        canvas.height = video.videoHeight * scale;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const found = jsQR(data, width, height, { inversionAttempts: 'dontInvert' });
        if (found?.data) {
          onCodeRef.current(found.data);
          return;
        }
      }
      timer = setTimeout(scan, SCAN_EVERY_MS);
    }

    async function start() {
      try {
        if (!navigator.mediaDevices) throw new Error('no camera support');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped) return stopCamera();
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setProblem(null);
        scan();
      } catch (err) {
        if (stopped) return;
        setProblem(err.name === 'NotAllowedError'
          ? 'Camera access is blocked. Allow it in your browser settings, or type the code below.'
          : 'No camera could be started. Type the code below instead.');
      }
    }
    function stopCamera() {
      stream?.getTracks().forEach((track) => track.stop());
    }
    start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stopCamera();
    };
  }, [active]);

  return { videoRef, problem };
}
