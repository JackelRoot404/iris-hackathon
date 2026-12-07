// Carries App's screen-reader focus controller (src/a11yFocus.ts) to the
// destination headings. Outside App's provider it is the no-op controller.
import { createContext } from "react";
import { NO_FOCUS, type FocusController } from "./a11yFocus";

export const FocusContext = createContext<FocusController>(NO_FOCUS);
