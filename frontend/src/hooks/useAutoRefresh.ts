import { useEffect } from 'react';
import { UI_CONSTANTS } from '../constants';

export function useAutoRefresh(callback: () => Promise<void> | void, cleanup?: () => void): void {
  useEffect(() => {
    void callback();
    const timer = window.setInterval(() => {
      void callback();
    }, UI_CONSTANTS.AUTO_REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      cleanup?.();
    };
  }, [callback, cleanup]);
}
