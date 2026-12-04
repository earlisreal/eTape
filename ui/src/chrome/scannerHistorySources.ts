import { createContext } from "react";

export const ScannerHistorySourcesContext = createContext<readonly { id: string; label: string }[]>([]);
