// Typing.jsx is plain JavaScript (the signed-in app is JSX); this is all the homepage's TypeScript needs from it.
import type { ReactElement } from "react";

export function useTypewriter(text: string, options?: { enabled?: boolean; onTick?: () => void }): { shown: string; done: boolean };
export function CyclingWord(props: { words: readonly string[]; interval?: number }): ReactElement;
