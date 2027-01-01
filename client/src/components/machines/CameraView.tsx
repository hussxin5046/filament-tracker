import { useEffect, useState } from 'react';
import { Camera, CameraOff } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Muted } from '@/components/ui/Display';
import { useWorkspace } from '@/context/WorkspaceContext';
import { api } from '@/lib/api';
import styles from '@/components/machines/Machines.module.css';

/** The pause between one picture arriving and asking for the next. */
const GAP_MS = 2000;
/** One dropped picture is not worth a word; this many in a row are. */
const TRIES = 3;

/**
 * What a printer's own camera sees, one new picture about every two seconds. Nothing is fetched until it is asked
 * for, or while the page is out of sight, so a forgotten tab does not use up anyone's data.
 */
export function CameraView({ printerId, live }: { printerId: string; live: boolean }) {
  const [shown, setShown] = useState(false);
  // Kept in place, so a camera being watched comes back by itself when the printer does.
  if (!live) return null;
  return (
    <div className={styles.camera}>
      {shown && <Feed printerId={printerId} />}
      <div>
        <Button size="sm" icon={shown ? CameraOff : Camera} onClick={() => setShown(!shown)}>
          {shown ? 'Hide camera' : 'Show camera'}
        </Button>
      </div>
    </div>
  );
}

function Feed({ printerId }: { printerId: string }) {
  const { wsPath } = useWorkspace();
  const path = wsPath(`/printers/${printerId}/camera`);
  const [picture, setPicture] = useState<{ url: string; at: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!path) return;
    let gone = false;
    let timer: number | undefined;
    let url: string | null = null;
    let failures = 0;
    let asking = false;

    const next = async () => {
      if (gone || asking || document.hidden) return;
      asking = true;
      try {
        const blob = await api.blob(path);
        if (gone) return;
        failures = 0;
        const old = url;
        url = URL.createObjectURL(blob);
        setPicture({ url, at: Date.now() });
        setProblem(null);
        if (old) URL.revokeObjectURL(old);
      } catch (cause) {
        if (gone) return;
        failures += 1;
        // With a picture on screen, a hiccup is given a chance to pass. Without one, say what is wrong at once.
        if (!url || failures >= TRIES) {
          setProblem((cause as Error).message);
          return; // until Try again is pressed
        }
      } finally {
        asking = false;
      }
      timer = window.setTimeout(next, GAP_MS);
    };
    const seen = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      void next();
    };
    document.addEventListener('visibilitychange', seen);
    void next();
    return () => {
      gone = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
      if (url) URL.revokeObjectURL(url);
      setPicture(null);
    };
  }, [path, round]);

  if (problem) {
    return (
      <div role="alert" className={styles.cameraProblem}>
        <Muted>{problem}</Muted>
        <div>
          <Button
            size="sm"
            onClick={() => {
              setProblem(null);
              setRound(round + 1);
            }}
          >
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (!picture) return <p role="status" className={styles.cameraWait}>Connecting to the camera. This can take up to half a minute.</p>;
  return (
    <figure className={styles.cameraFigure}>
      <img className={styles.cameraPicture} src={picture.url} alt="What the printer's camera sees" />
      <figcaption className={styles.cameraCaption}>Picture from {new Date(picture.at).toLocaleTimeString()}. A new one comes about every 2 seconds.</figcaption>
    </figure>
  );
}
