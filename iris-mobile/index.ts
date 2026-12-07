import { createElement } from 'react';
import { registerRootComponent } from 'expo';
import { SafeAreaProvider, initialWindowMetrics } from "react-native-safe-area-context";

import App from './App';

// The safe-area provider sits at the true root so App reads the device's
// actual system-bar insets (three-button or gesture navigation, cutouts).
const Root = () => createElement(SafeAreaProvider, { initialMetrics: initialWindowMetrics }, createElement(App));

// registerRootComponent calls AppRegistry.registerComponent('main', () => Root);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(Root);
