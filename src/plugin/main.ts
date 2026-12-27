import { Plugin } from 'obsidian';

/** Lifecycle only (design §5); features are wired in from src/core in later milestones. */
export default class StillCryptPlugin extends Plugin {
	async onload(): Promise<void> {}
}
