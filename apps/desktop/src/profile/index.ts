import type { ProfileBridge } from "../preload/profile.js";
import { mountProfileView } from "./view.js";
import "./styles.css";

declare const zhibiProfile: ProfileBridge;

mountProfileView(document, zhibiProfile, () => window.close());
