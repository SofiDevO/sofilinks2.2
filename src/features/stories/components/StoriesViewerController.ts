import type { Story, Comment } from "../types/stories.types";
import { storiesService } from "../services/stories.service";
import { getWebSocketUrl } from "@shared/helpers/stories.helpers";

const MAX_STATIC_DURATION_MS = 10_000;
const VIDEO_AUTOPLAY_DELAY_MS = 150;

export class StoriesViewerController {
  private modal: HTMLElement;
  private backdrop: HTMLElement;
  private track: HTMLElement;
  private progressBar: HTMLElement;
  private btnClose: HTMLElement;
  private btnPrev: HTMLButtonElement;
  private btnNext: HTMLButtonElement;
  private shareBtn: HTMLButtonElement | null;
  private unmuteBtn: HTMLButtonElement | null;
  private triggerBtn: HTMLElement | null;
  private standalone = false;

  private replyForm: HTMLFormElement;
  private replyInput: HTMLInputElement;
  private replySend: HTMLButtonElement;
  private likeBtn: HTMLButtonElement;
  private likeCountEl: HTMLElement;

  // New Comment Button & Drawer elements
  private commentsBtn: HTMLButtonElement;
  private commentsCountEl: HTMLElement;
  private commentsPanel: HTMLElement;
  private commentsCloseBtn: HTMLElement;
  private commentsListEl: HTMLElement;

  private viewport: HTMLElement;

  private stories: Story[] = [];
  private currentIndex = 0;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private videoPlayTimer: ReturnType<typeof setTimeout> | null = null;
  private loaded = false;
  private isOpen = false;

  // Pause state managers
  private isPaused = false;
  private startTime = 0;
  private totalDuration = 0;
  private elapsedTime = 0;
  private remainingTime = 0;

  // Cache to track whether floating comments animation has run on current story load
  private animatedStories = new Set<string>();
  private activeBubbleTimers: number[] = [];
  private notifiedCommentIds = new Set<string>();
  private pendingBubbleTexts: string[] = [];

  // Realtime state
  private roomSocket: WebSocket | null = null;
  private roomSocketStoryId: string | null = null;
  private roomReconnectTimer: number | null = null;
  private hubSocket: WebSocket | null = null;
  private hubReconnectTimer: number | null = null;
  private currentComments: Comment[] = [];

  constructor() {
    this.modal = document.getElementById("stories-modal")!;
    this.backdrop = document.getElementById("stories-backdrop")!;
    this.track = document.getElementById("stories-track")!;
    this.progressBar = document.getElementById("stories-progress-bar")!;
    this.btnClose = document.getElementById("stories-close")!;
    this.btnPrev = document.getElementById("stories-prev") as HTMLButtonElement;
    this.btnNext = document.getElementById("stories-next") as HTMLButtonElement;
    this.shareBtn = document.getElementById("stories-share-btn") as HTMLButtonElement | null;
    this.unmuteBtn = document.getElementById("stories-unmute-btn") as HTMLButtonElement | null;
    this.triggerBtn = document.getElementById("story-avatar-btn");
    this.standalone = this.modal.dataset.standalone === "true";

    this.replyForm = document.getElementById("stories-reply-form") as HTMLFormElement;
    this.replyInput = document.getElementById("stories-reply-input") as HTMLInputElement;
    this.replySend = document.getElementById("stories-reply-send") as HTMLButtonElement;
    this.likeBtn = document.getElementById("stories-like-btn") as HTMLButtonElement;
    this.likeCountEl = document.getElementById("stories-like-count")!;

    // comments panel drawer & footer elements
    this.commentsBtn = document.getElementById("stories-comments-btn") as HTMLButtonElement;
    this.commentsCountEl = document.getElementById("stories-comments-count")!;
    this.commentsPanel = document.getElementById("stories-comments-panel")!;
    this.commentsCloseBtn = document.getElementById("stories-comments-close")!;
    this.commentsListEl = document.getElementById("stories-comments-list")!;

    this.viewport = this.modal.querySelector(".stories-viewport") as HTMLElement;

    this.init();
  }

  private async init() {
    // Bind modal controls that should always be active regardless of stories presence
    this.btnClose.addEventListener("click", () => this.closeModal());
    this.backdrop.addEventListener("click", () => this.closeModal());

    const res = await storiesService.getActiveStories();
    if (res.success && res.data && res.data.length > 0) {
      this.stories = res.data;
      this.loaded = true;
      this.buildProgressSegments();

      this.initEvents();
      this.openStoriesHub();

      const requestedId = this.getRequestedStoryId();
      if (requestedId) {
        const requestedIndex = this.stories.findIndex((story) => story.id === requestedId);
        if (requestedIndex >= 0) {
          this.openModal(requestedIndex);
        } else if (this.standalone) {
          this.showUnavailableState();
        } else {
          this.checkAutoOpen();
        }
        return;
      }

      this.checkAutoOpen();
    } else {
      this.stories = [];
      this.loaded = true;
      if (this.getRequestedStoryId() && this.standalone) {
        this.showUnavailableState();
      } else {
        this.deactivateTrigger();
      }
    }
  }

  private getRequestedStoryId(): string | null {
    const fromModal = this.modal.dataset.storyId?.trim();
    if (fromModal) return fromModal;

    const fromQuery = new URLSearchParams(window.location.search).get("story")?.trim();
    return fromQuery || null;
  }

  private showUnavailableState() {
    const unavailable = document.getElementById("story-unavailable");
    if (unavailable) unavailable.hidden = false;
  }

  private deactivateTrigger() {
    if (this.triggerBtn) {
      const ring = this.triggerBtn.querySelector(".story-ring") as HTMLElement;
      if (ring) ring.style.display = "none";
      this.triggerBtn.style.cursor = "default";
      this.triggerBtn.style.pointerEvents = "none"; // Disable all mouse interactions
    }
  }

  private activateTrigger() {
    if (!this.triggerBtn) return;
    const ring = this.triggerBtn.querySelector(".story-ring") as HTMLElement | null;
    if (ring) ring.style.display = "";
    this.triggerBtn.style.cursor = "pointer";
    this.triggerBtn.style.pointerEvents = "";
  }

  private initEvents() {
    this.triggerBtn?.addEventListener("click", () => this.openModal());

    this.shareBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.handleShare();
    });

    this.unmuteBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.unmuteActiveVideo();
    });

    this.btnPrev.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.currentIndex > 0) this.goToStory(this.currentIndex - 1);
    });

    this.btnNext.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.currentIndex < this.stories.length - 1) {
        this.goToStory(this.currentIndex + 1);
      } else {
        this.closeModal();
      }
    });

    // Toggle pause/resume on canvas/media click (only if comments panel is closed)
    this.track.addEventListener("click", () => {
      if (!this.commentsPanel.classList.contains("is-open")) {
        this.togglePause();
      }
    });

    // Reply input keyboard & state triggers
    this.replyInput.addEventListener("focus", () => this.pauseStory());
    this.replyInput.addEventListener("blur", () => {
      setTimeout(() => {
        if (document.activeElement !== this.replyInput && !this.commentsPanel.classList.contains("is-open")) {
          this.resumeStory();
        }
      }, 150);
    });

    this.replyInput.addEventListener("input", () => {
      this.replySend.disabled = !this.replyInput.value.trim();
    });

    this.replyForm.addEventListener("submit", (e) => this.submitComment(e));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.flushPendingBubbles();
    });
    this.likeBtn.addEventListener("click", (e) => {
      e.stopPropagation(); // Avoid screen pause
      this.handleLike();
    });

    // Toggle comments panel (BottomSheet)
    this.commentsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openCommentsPanel();
    });

    this.commentsCloseBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeCommentsPanel();
    });

    document.addEventListener("keydown", (e) => {
      if (!this.modal.classList.contains("is-open")) return;
      if (document.activeElement === this.replyInput) return;

      if (e.key === "Escape") {
        if (this.commentsPanel.classList.contains("is-open")) {
          this.closeCommentsPanel();
        } else {
          this.closeModal();
        }
      }
      if (e.key === "Space") {
        e.preventDefault();
        if (!this.commentsPanel.classList.contains("is-open")) {
          this.togglePause();
        }
      }
      if (e.key === "ArrowRight") {
        if (this.commentsPanel.classList.contains("is-open")) return;
        if (this.currentIndex < this.stories.length - 1) {
          this.goToStory(this.currentIndex + 1);
        } else {
          this.closeModal();
        }
      }
      if (e.key === "ArrowLeft") {
        if (this.commentsPanel.classList.contains("is-open")) return;
        if (this.currentIndex > 0) this.goToStory(this.currentIndex - 1);
      }
    });
  }

  private checkAutoOpen() {
    if (this.triggerBtn) {
      const latestId = this.triggerBtn.getAttribute("data-latest-id");
      const seenId = localStorage.getItem("last_seen_story_id");
      if (latestId && seenId !== latestId) {
        this.openModal();
        localStorage.setItem("last_seen_story_id", latestId);
      }
    }
  }

  // --- Helpers ---

  private getActiveVideo(): HTMLVideoElement | null {
    return this.track.querySelector("video");
  }

  private stopActiveMedia() {
    this.clearVideoPlayTimer();
    this.hideUnmuteButton();
    const video = this.getActiveVideo();
    if (video) {
      video.pause();
      video.src = "";
      video.load();
    }
  }

  private clearVideoPlayTimer() {
    if (this.videoPlayTimer) {
      clearTimeout(this.videoPlayTimer);
      this.videoPlayTimer = null;
    }
  }

  private showUnmuteButton() {
    if (this.unmuteBtn) this.unmuteBtn.hidden = false;
  }

  private hideUnmuteButton() {
    if (this.unmuteBtn) this.unmuteBtn.hidden = true;
  }

  private unmuteActiveVideo() {
    const video = this.getActiveVideo();
    if (!video) {
      this.hideUnmuteButton();
      return;
    }

    video.muted = false;
    video.volume = 1;

    if (video.paused) {
      this.hideUnmuteButton();
      return;
    }

    video
      .play()
      .then(() => this.hideUnmuteButton())
      .catch(() => {
        video.muted = true;
        this.showUnmuteButton();
      });
  }

  private clearTimers() {
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.progressTimer = null;
    this.clearBubbleTimers();
  }

  private clearBubbleTimers() {
    this.activeBubbleTimers.forEach((t) => clearTimeout(t));
    this.activeBubbleTimers = [];
  }

  // --- Pause/Resume logic ---

  private pauseStory() {
    if (this.isPaused || !this.isOpen || this.stories.length === 0) return;
    this.isPaused = true;

    this.clearTimers();

    const video = this.getActiveVideo();
    if (video) {
      video.pause();
    }

    this.elapsedTime = Date.now() - this.startTime;
    this.remainingTime = this.totalDuration - this.elapsedTime;
    if (this.remainingTime < 0) this.remainingTime = 0;

    const segments = this.progressBar.querySelectorAll(".story-progress-segment");
    const currentFill = segments[this.currentIndex]?.querySelector(".story-progress-fill") as HTMLElement;
    if (currentFill) {
      const pct = Math.min(100, (this.elapsedTime / this.totalDuration) * 100);
      currentFill.style.transition = "none";
      currentFill.style.width = `${pct}%`;
    }
  }

  private resumeStory() {
    if (!this.isPaused || !this.isOpen || this.stories.length === 0) return;
    this.isPaused = false;

    const video = this.getActiveVideo();
    if (video) {
      video.play().catch(() => {});
    }

    const segments = this.progressBar.querySelectorAll(".story-progress-segment");
    const currentFill = segments[this.currentIndex]?.querySelector(".story-progress-fill") as HTMLElement;
    if (currentFill && this.remainingTime > 0) {
      this.startTime = Date.now();
      this.totalDuration = this.remainingTime;

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          currentFill.style.transition = `width ${this.remainingTime}ms linear`;
          currentFill.style.width = "100%";
        });
      });

      this.progressTimer = setTimeout(
        () => this.advanceStory(),
        this.remainingTime + (this.getActiveVideo() ? 1000 : 0),
      );
    }
  }

  private togglePause() {
    if (this.isPaused) {
      this.resumeStory();
    } else {
      this.pauseStory();
    }
  }

  // --- Modal lifecycle ---

  private openModal(index = 0) {
    if (this.isOpen) return;
    if (this.stories.length === 0) return;
    
    this.isOpen = true;
    this.modal.classList.add("is-open");
    this.modal.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    this.animatedStories.clear(); // Reset anim state
    this.goToStory(index);
  }

  private closeModal() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.closeCommentsPanel();
    this.closeRoomSocket();
    this.clearTimers();
    this.stopActiveMedia();
    this.currentComments = [];
    this.notifiedCommentIds.clear();
    this.pendingBubbleTexts = [];
    this.track.innerHTML = "";
    this.modal.classList.remove("is-open");
    this.modal.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";

    // Clear input
    this.replyInput.value = "";
    this.replySend.disabled = true;

    if (this.standalone) {
      window.location.href = "/";
      return;
    }

    const url = new URL(window.location.href);
    if (url.searchParams.has("story")) {
      url.searchParams.delete("story");
      window.history.replaceState(window.history.state, "", url.toString());
    }
  }

  // --- Share & URL sync ---

  private async handleShare() {
    const story = this.stories[this.currentIndex];
    if (!story) return;

    const url = `${window.location.origin}/?story=${story.id}`;
    const shareData = {
      title: "Story de Sofi",
      text: "He publicado una nueva story",
      url,
    };

    if (typeof navigator.share === "function") {
      try {
        await navigator.share(shareData);
        return;
      } catch (error: any) {
        if (error?.name === "AbortError") return;
      }
    }

    try {
      await navigator.clipboard.writeText(url);
      this.showShareToast("Enlace copiado");
    } catch {
      this.showShareToast("No se pudo copiar el enlace");
    }
  }

  private showShareToast(message: string) {
    const existing = this.viewport.querySelector(".story-share-toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.className = "story-share-toast";
    toast.textContent = message;
    this.viewport.appendChild(toast);

    window.setTimeout(() => toast.remove(), 2200);
  }

  private syncUrlWithStory(storyId: string) {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("story")) return;
    url.searchParams.set("story", storyId);
    window.history.replaceState(window.history.state, "", url.toString());
  }

  // --- Realtime sockets ---

  private connectStoryRoom(storyId: string) {
    this.closeRoomSocket();
    this.roomSocketStoryId = storyId;
    this.openStorySocket(storyId);
  }

  private openStorySocket(storyId: string) {
    if (this.roomSocketStoryId !== storyId || !this.isOpen) return;

    const socket = new WebSocket(getWebSocketUrl(`/api/v1/stories/${storyId}/ws`));
    this.roomSocket = socket;

    socket.addEventListener("message", (event) => {
      if (this.roomSocketStoryId !== storyId) return;
      try {
        this.handleRoomEvent(storyId, JSON.parse(String(event.data)));
      } catch (error) {
        console.error("[Stories] Invalid realtime room event", error);
      }
    });

    socket.addEventListener("close", () => {
      if (this.roomSocket !== socket) return;
      this.roomSocket = null;
      if (
        this.roomSocketStoryId === storyId &&
        this.isOpen &&
        this.stories[this.currentIndex]?.id === storyId
      ) {
        this.roomReconnectTimer = window.setTimeout(() => {
          this.roomReconnectTimer = null;
          this.openStorySocket(storyId);
        }, 2500);
      }
    });

    socket.addEventListener("error", () => {
      try {
        socket.close();
      } catch {
        // Socket is already closed.
      }
    });
  }

  private closeRoomSocket() {
    if (this.roomReconnectTimer !== null) {
      window.clearTimeout(this.roomReconnectTimer);
      this.roomReconnectTimer = null;
    }
    this.roomSocketStoryId = null;
    const socket = this.roomSocket;
    this.roomSocket = null;
    if (socket) {
      try {
        socket.close(1000, "Story changed");
      } catch {
        // Socket is already closed.
      }
    }
  }

  private openStoriesHub() {
    const socket = new WebSocket(getWebSocketUrl("/api/v1/stories/ws"));
    this.hubSocket = socket;

    socket.addEventListener("message", (event) => {
      try {
        this.handleHubEvent(JSON.parse(String(event.data)));
      } catch (error) {
        console.error("[Stories] Invalid realtime hub event", error);
      }
    });

    socket.addEventListener("close", () => {
      if (this.hubSocket !== socket) return;
      this.hubSocket = null;
      this.hubReconnectTimer = window.setTimeout(() => {
        this.hubReconnectTimer = null;
        this.openStoriesHub();
      }, 3000);
    });

    socket.addEventListener("error", () => {
      try {
        socket.close();
      } catch {
        // Socket is already closed.
      }
    });
  }

  private handleHubEvent(event: any) {
    if (event?.type === "stories_snapshot" && Array.isArray(event.stories)) {
      const active = event.stories as Story[];
      if (this.stories.length === 0) {
        this.stories = active;
        if (active.length > 0) this.activateTrigger();
        this.buildProgressSegments();
        this.updateNav();
        return;
      }
      active.forEach((story) => {
        if (!this.stories.some((item) => item.id === story.id)) {
          this.stories.push(story);
          this.activateTrigger();
        }
      });
      const activeIds = new Set(active.map((story) => story.id));
      const removedIds = this.stories
        .filter((story) => !activeIds.has(story.id))
        .map((story) => story.id);
      removedIds.forEach((storyId) => this.removeStoryById(storyId));
      this.buildProgressSegments();
      this.updateNav();
      return;
    }

    if (event?.type === "story_created" && event.story) {
      if (!this.stories.some((story) => story.id === event.story.id)) {
        this.stories.push(event.story);
        this.activateTrigger();
        this.buildProgressSegments();
        this.updateNav();
      }
      return;
    }

    if (event?.type === "story_deleted" && event.storyId) {
      this.removeStoryById(event.storyId);
    }
  }

  private removeStoryById(storyId: string) {
    const index = this.stories.findIndex((story) => story.id === storyId);
    if (index === -1) return;

    this.stories.splice(index, 1);

    if (this.stories.length === 0) {
      if (this.isOpen) this.closeModal();
      this.buildProgressSegments();
      this.deactivateTrigger();
      return;
    }

    if (!this.isOpen) {
      this.buildProgressSegments();
      this.updateNav();
      return;
    }

    if (index < this.currentIndex) {
      this.currentIndex -= 1;
      this.buildProgressSegments();
      this.updateNav();
      return;
    }

    if (index === this.currentIndex) {
      this.currentIndex = Math.min(this.currentIndex, this.stories.length - 1);
      this.buildProgressSegments();
      this.goToStory(this.currentIndex);
      return;
    }

    this.buildProgressSegments();
    this.updateNav();
  }

  private handleRoomEvent(storyId: string, event: any) {
    if (this.stories[this.currentIndex]?.id !== storyId) return;

    switch (event?.type) {
      case "story_snapshot": {
        if (typeof event.likesCount === "number") {
          this.likeCountEl.textContent = event.likesCount.toString();
        }
        const comments: Comment[] = Array.isArray(event.comments) ? event.comments : [];
        this.currentComments = this.mergeComments([], comments);
        this.renderComments(storyId, true);
        comments.forEach((comment) => this.notifyNewComment(comment));
        break;
      }
      case "comment_added": {
        const comment = event.comment as Comment | undefined;
        if (!comment) break;
        if (!this.currentComments.some((item) => item.id === comment.id)) {
          this.currentComments = this.mergeComments(this.currentComments, [comment]);
          this.renderComments(storyId, false);
        }
        this.notifyNewComment(comment);
        break;
      }
      case "comment_deleted": {
        this.currentComments = this.currentComments.filter(
          (item) => item.id !== event.commentId,
        );
        this.renderComments(storyId, false);
        break;
      }
      case "like_updated": {
        if (typeof event.likesCount === "number") {
          this.likeCountEl.textContent = event.likesCount.toString();
        }
        break;
      }
      case "story_updated": {
        if (event.story) {
          const index = this.stories.findIndex((story) => story.id === event.story.id);
          if (index >= 0) this.stories[index] = event.story;
        }
        break;
      }
      case "story_deleted": {
        this.removeStoryById(storyId);
        break;
      }
    }
  }

  private mergeComments(base: Comment[], incoming: Comment[]): Comment[] {
    const map = new Map<string, Comment>();
    base.forEach((comment) => map.set(comment.id, comment));
    incoming.forEach((comment) => map.set(comment.id, comment));
    return Array.from(map.values()).sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
  }

  private renderComments(storyId: string, allowAnimate: boolean) {
    if (this.stories[this.currentIndex]?.id !== storyId) return;

    const comments = this.currentComments;
    if (comments.length > 0) {
      this.commentsCountEl.textContent = comments.length.toString();
      this.commentsBtn.classList.remove("hidden");

      const fragment = document.createDocumentFragment();
      comments.forEach((comment) => {
        const bubble = document.createElement("div");
        bubble.className = "comment-item-bubble";

        const content = document.createElement("span");
        content.className = "comment-item-content";
        content.textContent = comment.content;

        const date = document.createElement("span");
        date.className = "comment-item-date";
        date.textContent = new Date(comment.createdAt).toLocaleDateString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
        });

        bubble.append(content, date);
        fragment.appendChild(bubble);
      });
      this.commentsListEl.replaceChildren(fragment);

      if (allowAnimate && !this.animatedStories.has(storyId)) {
        this.animatedStories.add(storyId);
        this.triggerFloatingComments(comments);
      }
    } else {
      this.commentsBtn.classList.add("hidden");
      this.commentsCountEl.textContent = "0";
      const placeholder = document.createElement("p");
      placeholder.className = "no-comments-placeholder";
      placeholder.textContent = "Aún no hay respuestas en esta story";
      this.commentsListEl.replaceChildren(placeholder);
    }
  }

  // --- Bottom Sheet comments panel ---

  private openCommentsPanel() {
    this.pauseStory();
    this.commentsPanel.classList.add("is-open");
  }

  private closeCommentsPanel() {
    if (this.commentsPanel.classList.contains("is-open")) {
      this.commentsPanel.classList.remove("is-open");
      this.resumeStory();
    }
  }

  // --- Data loading & Interactions ---

  private buildProgressSegments() {
    this.progressBar.innerHTML = this.stories
      .map(
        (_, i) =>
          `<div class="story-progress-segment" data-index="${i}"><div class="story-progress-fill"></div></div>`,
      )
      .join("");
  }

  private async loadStoryLikes(storyId: string) {
    this.likeBtn.classList.remove("is-liked");
    this.likeCountEl.textContent = "0";

    const res = await storiesService.getLikesCount(storyId);
    if (res.success && res.data) {
      this.likeCountEl.textContent = res.data.count.toString();
      if (res.data.hasLiked) {
        this.likeBtn.classList.add("is-liked");
      }
    }
  }

  private async loadStoryComments(storyId: string) {
    if (this.currentComments.length === 0) {
      this.commentsBtn.classList.add("hidden");
      this.commentsCountEl.textContent = "0";
      this.commentsListEl.innerHTML = `<div class="spinner-container"><span class="spinner"></span></div>`;
    }

    const res = await storiesService.getComments(storyId);
    if (this.stories[this.currentIndex]?.id !== storyId) return;

    if (!res.success || !res.data) {
      if (this.currentComments.length === 0) {
        this.commentsListEl.innerHTML = `<p class="no-comments-placeholder">Error al cargar comentarios</p>`;
      }
      return;
    }

    this.currentComments = this.mergeComments(this.currentComments, res.data);
    this.renderComments(storyId, true);
    res.data.forEach((comment) => this.notifyNewComment(comment));
  }

  private notifyNewComment(comment: Comment) {
    if (!comment?.id || this.notifiedCommentIds.has(comment.id)) return;
    this.notifiedCommentIds.add(comment.id);
    if (!this.isOpen) return;

    if (document.hidden) {
      this.pendingBubbleTexts.push(comment.content);
      if (this.pendingBubbleTexts.length > 5) this.pendingBubbleTexts.shift();
      return;
    }

    this.spawnCommentBubble(comment.content);
  }

  private flushPendingBubbles() {
    if (!this.isOpen) {
      this.pendingBubbleTexts = [];
      return;
    }
    const texts = this.pendingBubbleTexts.splice(0);
    texts.forEach((text, index) => {
      const timer = setTimeout(() => {
        if (!this.isOpen) return;
        this.spawnCommentBubble(text);
      }, index * 800) as unknown as number;
      this.activeBubbleTimers.push(timer);
    });
  }

  private triggerFloatingComments(comments: Comment[]) {
    comments.forEach((comment) => this.notifiedCommentIds.add(comment.id));

    // Clear any previous scheduled bubbles
    this.clearBubbleTimers();

    // Remove any floating bubbles left in viewport
    const oldBubbles = this.viewport.querySelectorAll(".story-comment-bubble");
    oldBubbles.forEach((b) => b.remove());

    // Sort comments by newest first (default api response is usually newest or oldest, sort just in case)
    const sortedComments = [...comments].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    // Limit to latest 5 to avoid cluttering screen
    const itemsToAnimate = sortedComments.slice(0, 5);

    itemsToAnimate.forEach((c, index) => {
      const timer = setTimeout(() => {
        if (!this.isOpen || this.isPaused) return;
        this.spawnCommentBubble(c.content);
      }, index * 800) as unknown as number; // Escalate spawning
      
      this.activeBubbleTimers.push(timer);
    });
  }

  private spawnCommentBubble(text: string) {
    const bubble = document.createElement("div");
    bubble.className = "story-comment-bubble";
    bubble.textContent = text;

    // Random horizontal position (within 10% to 55% to avoid overlapping footer buttons)
    const randomLeft = 10 + Math.random() * 45;
    bubble.style.left = `${randomLeft}%`;

    // Clean up bubble element from DOM after animation completes
    bubble.addEventListener("animationend", () => {
      bubble.remove();
    });

    this.viewport.appendChild(bubble);
  }

  private async handleLike() {
    const story = this.stories[this.currentIndex];
    if (!story) return;

    if (this.likeBtn.classList.contains("is-liked")) {
       return; // Already liked
    }

    this.likeBtn.classList.add("is-liked");
    const currentVal = parseInt(this.likeCountEl.textContent || "0", 10);
    this.likeCountEl.textContent = (currentVal + 1).toString();

    await storiesService.addLike(story.id);
  }

  private async submitComment(e: Event) {
    e.preventDefault();
    const story = this.stories[this.currentIndex];
    if (!story) return;

    const content = this.replyInput.value.trim();
    if (!content) return;

    this.replyInput.value = "";
    this.replySend.disabled = true;
    this.replyInput.blur();

    const originalPlaceholder = this.replyInput.placeholder;
    this.replyInput.placeholder = "¡Respuesta enviada!";
    setTimeout(() => {
      this.replyInput.placeholder = originalPlaceholder;
    }, 2000);

    // Optimistically reload comments list after sending comment
    await storiesService.addComment(story.id, content);
    this.loadStoryComments(story.id);
  }

  // --- Renderers ---

  private renderTextStory(story: Story, container: HTMLElement) {
    const canvas = document.createElement("canvas");

    const rect = this.viewport.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";

    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#6d28d9");
    grad.addColorStop(1, "#0f0a1e");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const text = story.textContent ?? "";
    const maxWidth = w - 60;
    const baseFontSize = Math.max(
      18,
      Math.min(48, Math.floor((w * 0.9) / Math.max(Math.sqrt(text.length), 1))),
    );
    ctx.font = `bold ${baseFontSize}px 'Inter', system-ui, sans-serif`;
    ctx.fillStyle = "white";
    ctx.textAlign = "center";
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 10;

    const words = text.split(" ");
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);

    const lineHeight = baseFontSize * 1.4;
    const totalHeight = lines.length * lineHeight;
    let y = (h - totalHeight) / 2 + baseFontSize;
    for (const l of lines) {
      ctx.fillText(l, w / 2, y);
      y += lineHeight;
    }

    container.appendChild(canvas);
  }

  private renderImageStory(story: Story, container: HTMLElement) {
    const img = document.createElement("img");
    img.src = story.mediaUrl ?? "";
    img.alt = "Story";
    img.style.width = "100%";
    img.style.height = "100%";
    img.style.objectFit =
      story.imageAspectRatio === "9:16" ? "cover" : "contain";
    
    // Smooth transition to avoid blank image flash
    img.style.opacity = "0";
    img.style.transition = "opacity 0.15s ease-in-out";
    img.addEventListener("load", () => {
      img.style.opacity = "1";
    });

    container.appendChild(img);
  }

  private renderVideoStory(story: Story, container: HTMLElement) {
    const video = document.createElement("video");
    video.src = story.mediaUrl ?? "";
    video.muted = false;
    video.loop = false;
    video.playsInline = true;
    video.setAttribute("webkit-playsinline", "true");
    video.setAttribute("preload", "auto");
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.objectFit = "cover";

    // Hide video element until it actually starts playing to prevent native play button flash
    video.style.opacity = "0";
    video.style.transition = "opacity 0.2s ease-in-out";

    let progressSynced = false;

    video.addEventListener("playing", () => {
      video.style.opacity = "1";

      // Start the progress timer from actual playback, not metadata load,
      // so buffering or autoplay delays cannot close the story early.
      if (progressSynced) return;
      if (!video.isConnected || video !== this.getActiveVideo()) return;
      progressSynced = true;

      const durationMs =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration * 1000
          : 0;
      if (durationMs > 0) {
        this.syncProgressBarDuration(durationMs, 1000);
      }
    });

    video.addEventListener("ended", () => {
      if (!video.isConnected || video !== this.getActiveVideo()) return;
      this.advanceStory();
    });

    container.appendChild(video);

    // Small delay before playing so the media element is attached and ready,
    // which lets the video start with audio whenever the browser allows it.
    this.clearVideoPlayTimer();
    this.videoPlayTimer = setTimeout(() => {
      this.videoPlayTimer = null;
      if (!video.isConnected || !this.isOpen || this.isPaused) return;

      // Autoplay fallback: if the browser blocks unmuted play (for example on a shared link
      // opened without a user gesture), play muted and offer a button to enable sound.
      video.play().catch((err) => {
        if (!video.isConnected) return;
        console.warn("Autoplay blocked, retrying muted...", err);
        video.muted = true;
        this.showUnmuteButton();
        video.play().catch((e) => console.error("Play failed even when muted:", e));
      });
    }, VIDEO_AUTOPLAY_DELAY_MS);
  }

  // --- Story navigation ---

  private goToStory(index: number) {
    this.clearTimers();
    this.stopActiveMedia();
    this.currentIndex = index;

    // Ensure comments drawer is closed when changing stories
    if (this.commentsPanel.classList.contains("is-open")) {
      this.commentsPanel.classList.remove("is-open");
    }

    const story = this.stories[index];
    if (!story) return;

    this.syncUrlWithStory(story.id);
    this.currentComments = [];
    this.notifiedCommentIds.clear();
    this.pendingBubbleTexts = [];
    this.connectStoryRoom(story.id);

    this.track.innerHTML = "";
    const slide = document.createElement("div");
    slide.className = "story-slide";

    if (story.mediaType === "text") {
      this.renderTextStory(story, slide);
    } else if (story.mediaType === "image") {
      this.renderImageStory(story, slide);
    } else {
      this.renderVideoStory(story, slide);
    }

    this.track.appendChild(slide);
    this.updateNav();
    this.loadStoryLikes(story.id);
    this.loadStoryComments(story.id); // Triggers drawer list load + floating animation

    // Reset pause state managers
    this.isPaused = false;
    this.elapsedTime = 0;
    this.remainingTime = 0;

    this.startProgress(MAX_STATIC_DURATION_MS);
  }

  private startProgress(duration: number) {
    const segments = this.progressBar.querySelectorAll(".story-progress-segment");
    segments.forEach((s, i) => {
      const fill = s.querySelector(".story-progress-fill") as HTMLElement;
      fill.style.transition = "none";
      fill.style.width = i < this.currentIndex ? "100%" : "0%";
    });

    const currentFill = segments[this.currentIndex]?.querySelector(
      ".story-progress-fill",
    ) as HTMLElement;
    if (!currentFill) return;

    this.isPaused = false;
    this.startTime = Date.now();
    this.totalDuration = duration;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        currentFill.style.transition = `width ${duration}ms linear`;
        currentFill.style.width = "100%";
      });
    });

    this.clearTimers();
    this.progressTimer = setTimeout(() => this.advanceStory(), duration);
  }

  private syncProgressBarDuration(durationMs: number, extraWaitMs = 0) {
    this.clearTimers();
    const segments = this.progressBar.querySelectorAll(".story-progress-segment");
    const currentFill = segments[this.currentIndex]?.querySelector(
      ".story-progress-fill",
    ) as HTMLElement;
    if (!currentFill) return;

    this.isPaused = false;
    this.startTime = Date.now();
    this.totalDuration = durationMs;

    currentFill.style.transition = "none";
    currentFill.style.width = "0%";

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        currentFill.style.transition = `width ${durationMs}ms linear`;
        currentFill.style.width = "100%";
      });
    });

    this.progressTimer = setTimeout(() => this.advanceStory(), durationMs + extraWaitMs);
  }

  private advanceStory() {
    if (this.currentIndex < this.stories.length - 1) {
      this.goToStory(this.currentIndex + 1);
    } else {
      this.closeModal();
    }
  }

  private updateNav() {
    this.btnPrev.disabled = this.currentIndex === 0;
    this.btnNext.disabled = this.currentIndex === this.stories.length - 1;
  }
}
