// BuddyFigure.jsx is plain JavaScript (the signed-in app is JSX); this is all the homepage's TypeScript needs from it.
import type { HTMLAttributes, ReactElement } from "react";
import type { BuddyRecord } from "./buddy-model.js";

export interface BuddyFigureProps extends Omit<HTMLAttributes<HTMLElement>, "onClick"> {
  buddy?: Partial<BuddyRecord> | null;
  size?: number;
  alive?: boolean;
  mood?: "idle" | "happy" | "thinking" | "talking" | "sleepy" | "giggle" | "wave";
  label?: string;
  onPress?: () => void;
  className?: string;
}

export const motionReduced: () => boolean;
export default function BuddyFigure(props: BuddyFigureProps): ReactElement;
