import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { openConfigSync, type ConfigSync } from "../configSync";

const KEY = "showLockTradingButton";

interface Commands {
  sendCommand(name: string, args: unknown): Promise<{ status: string; value?: unknown }>;
}

interface Preference {
  showLockTrading: boolean;
  saving: boolean;
  save(show: boolean): Promise<void>;
}

const Context = createContext<Preference | null>(null);

export function LockTradingPreferenceProvider({ commands, children }: { commands: Commands; children: ReactNode }): JSX.Element {
  const [showLockTrading, setShowLockTrading] = useState(true);
  const [saving, setSaving] = useState(false);
  const sync = useRef<{ channel: ConfigSync; refresh: () => Promise<void> } | null>(null);

  useEffect(() => {
    let revision = 0;
    let active = true;
    const refresh = async () => {
      const request = ++revision;
      const ack = await commands.sendCommand("GetConfig", { key: KEY });
      if (ack.status !== "accepted") throw new Error("Could not read Lock Trading button preference.");
      if (active && revision === request) setShowLockTrading(ack.value !== false);
    };
    const refreshInBackground = () => { void refresh().catch(() => {}); };
    const channel = openConfigSync(KEY, refreshInBackground);
    sync.current = { channel, refresh };
    refreshInBackground();
    return () => {
      active = false;
      sync.current = null;
      channel.close();
    };
  }, [commands]);

  const save = async (show: boolean) => {
    const connection = sync.current;
    setSaving(true);
    try {
      const ack = await commands.sendCommand("SetConfig", { key: KEY, value: show });
      if (ack.status !== "accepted") throw new Error("Could not save Lock Trading button preference.");
      if (connection && sync.current === connection) {
        connection.channel.notify();
        await connection.refresh();
      }
    } finally {
      setSaving(false);
    }
  };

  return <Context.Provider value={{ showLockTrading, saving, save }}>{children}</Context.Provider>;
}

export function useLockTradingPreference(): Preference {
  const preference = useContext(Context);
  if (!preference) throw new Error("LockTradingPreferenceProvider is missing");
  return preference;
}
