import { contextBridge, ipcRenderer } from "electron";
import {
  PROFILE_LIST_CHANNEL,
  PROFILE_RENAME_CHANNEL,
  PROFILE_SAVE_CHANNEL,
  PROFILE_SET_ENABLED_CHANNEL,
  type ProfileCreateInput,
  type ProfileMutationResult,
  type ProfileRenameInput,
  type ProfileSaveResult,
  type ProfileSetEnabledInput,
  type ProfileWindowSnapshot,
} from "../main/profile-policy.js";

const profileBridge = {
  list(): Promise<ProfileWindowSnapshot> {
    return ipcRenderer.invoke(PROFILE_LIST_CHANNEL);
  },
  save(input: ProfileCreateInput): Promise<ProfileSaveResult> {
    return ipcRenderer.invoke(PROFILE_SAVE_CHANNEL, input);
  },
  rename(input: ProfileRenameInput): Promise<ProfileMutationResult> {
    return ipcRenderer.invoke(PROFILE_RENAME_CHANNEL, input);
  },
  setEnabled(input: ProfileSetEnabledInput): Promise<ProfileMutationResult> {
    return ipcRenderer.invoke(PROFILE_SET_ENABLED_CHANNEL, input);
  },
};

export type ProfileBridge = typeof profileBridge;

contextBridge.exposeInMainWorld("zhibiProfile", profileBridge);
