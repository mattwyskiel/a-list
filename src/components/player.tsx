"use client";

import type { EntryChapter } from "@a-list/core";
import { Badge } from "@whiskey/web-ui/components/ui/badge";
import { buttonVariants } from "@whiskey/web-ui/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@whiskey/web-ui/components/ui/card";
import { Separator } from "@whiskey/web-ui/components/ui/separator";
import { cn } from "@whiskey/web-ui/lib/utils";
import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AudioPlayer from "react-h5-audio-player";
import "react-h5-audio-player/lib/styles.css";
import { getAlbumArtUrl } from "@/lib/album-art";
import { getChapterHash, parseChapterHash } from "@/lib/chapter-links";
import { seekChapterAudio } from "@/lib/chapter-playback";
import { getMediaSessionMetadata } from "@/lib/media-session";
import { parseTrackMetadata } from "@/lib/track-metadata";
import { getYouTubeEmbedUrl } from "@/lib/youtube";

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
});

type Chapter = EntryChapter;

export type PlayerProps = {
  mix: {
    id: number;
    title: string;
    description: string;
    audioUrl: string;
    albumArtUrl?: string;
    youtubeUrl?: string;
    publishDate: string;
    chapters?: Chapter[];
  };
};

function formatChapterTime(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remainingSeconds = safeSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
  }

  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function ChapterTitle({ title }: { title: string }) {
  const track = parseTrackMetadata(title);
  if (!track) {
    return title;
  }

  return (
    <>
      {track.trackNumber ? (
        <span className="mr-2 font-mono text-muted-foreground/65 text-xs tabular-nums">
          {String(track.trackNumber).padStart(2, "0")}
        </span>
      ) : null}
      <span className="font-semibold">{track.artist}</span>
      <span className="text-muted-foreground/65"> — </span>
      <span className="font-medium">{track.title}</span>
      {track.modification ? (
        <span className="text-muted-foreground/80">
          {" "}
          ({track.modification})
        </span>
      ) : null}
      {track.annotations.map((annotation) => (
        <span className="text-muted-foreground/65" key={annotation}>
          {" "}
          [{annotation}]
        </span>
      ))}
    </>
  );
}

function getActiveChapterIndex(
  chapters: readonly Chapter[],
  currentTime: number,
) {
  let activeIndex = -1;

  for (const [index, chapter] of chapters.entries()) {
    if (chapter.startTime > currentTime + 0.5) {
      break;
    }

    activeIndex = index;
  }

  return activeIndex;
}

function setMediaSessionActionHandler(
  mediaSession: MediaSession,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null,
) {
  try {
    mediaSession.setActionHandler(action, handler);
  } catch {
    // Browsers can expose Media Session while omitting individual actions.
  }
}

export function Player({ mix }: PlayerProps) {
  const playerRef = useRef<AudioPlayer>(null);
  const chapters = useMemo(
    () =>
      [...(mix.chapters ?? [])]
        .filter(
          (chapter) =>
            chapter.title.trim().length > 0 &&
            Number.isFinite(chapter.startTime) &&
            chapter.startTime >= 0,
        )
        .sort((a, b) => a.startTime - b.startTime),
    [mix.chapters],
  );
  const [activeChapterIndex, setActiveChapterIndex] = useState(() =>
    getActiveChapterIndex(chapters, 0),
  );
  const youtubeEmbedUrl = useMemo(
    () => getYouTubeEmbedUrl({ youtubeUrl: mix.youtubeUrl }),
    [mix.youtubeUrl],
  );

  useEffect(() => {
    if (
      !("mediaSession" in navigator) ||
      typeof MediaMetadata === "undefined"
    ) {
      return;
    }

    const mediaSession = navigator.mediaSession;
    const metadata = new MediaMetadata(
      getMediaSessionMetadata({
        title: mix.title,
        activeChapterTitle: chapters[activeChapterIndex]?.title,
        albumArtUrl: mix.albumArtUrl,
      }),
    );
    mediaSession.metadata = metadata;

    return () => {
      if (mediaSession.metadata === metadata) {
        mediaSession.metadata = null;
      }
    };
  }, [activeChapterIndex, chapters, mix.albumArtUrl, mix.title]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) {
      return;
    }

    const getAudio = () => playerRef.current?.audio.current;
    const seekBy = (offset: number) => {
      const audio = getAudio();
      if (!audio) {
        return;
      }

      const nextTime = Math.max(0, audio.currentTime + offset);
      audio.currentTime = Number.isFinite(audio.duration)
        ? Math.min(nextTime, audio.duration)
        : nextTime;
    };
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      [
        "play",
        () => {
          void getAudio()
            ?.play()
            .catch(() => undefined);
        },
      ],
      [
        "pause",
        () => {
          getAudio()?.pause();
        },
      ],
      [
        "seekbackward",
        ({ seekOffset }) => {
          seekBy(-(seekOffset ?? 10));
        },
      ],
      [
        "seekforward",
        ({ seekOffset }) => {
          seekBy(seekOffset ?? 10);
        },
      ],
      [
        "seekto",
        ({ fastSeek, seekTime }) => {
          const audio = getAudio();
          if (!audio || seekTime === undefined) {
            return;
          }

          if (fastSeek && typeof audio.fastSeek === "function") {
            audio.fastSeek(seekTime);
          } else {
            audio.currentTime = seekTime;
          }
        },
      ],
    ];

    for (const [action, handler] of handlers) {
      setMediaSessionActionHandler(navigator.mediaSession, action, handler);
    }

    return () => {
      for (const [action] of handlers) {
        setMediaSessionActionHandler(navigator.mediaSession, action, null);
      }
    };
  }, []);

  const seekToChapter = useCallback(
    (startTime: number, play = false) => {
      const audio = playerRef.current?.audio.current;
      if (!audio) {
        return;
      }

      // loadedmetadata will retry the current URL if media is not ready yet.
      const nextTime = seekChapterAudio(audio, startTime, play);
      if (nextTime !== null) {
        setActiveChapterIndex(getActiveChapterIndex(chapters, nextTime));
      }
    },
    [chapters],
  );

  const seekToLinkedChapter = useCallback(() => {
    const hash = window.location.hash;
    const startTime = hash === "" ? 0 : parseChapterHash(hash);
    if (startTime !== null) {
      seekToChapter(startTime);
    }
  }, [seekToChapter]);

  useEffect(() => {
    seekToLinkedChapter();
    window.addEventListener("hashchange", seekToLinkedChapter);
    return () => {
      window.removeEventListener("hashchange", seekToLinkedChapter);
    };
  }, [seekToLinkedChapter]);

  const handlePlaybackPositionChange = useCallback(
    (event: Event) => {
      setActiveChapterIndex(
        getActiveChapterIndex(
          chapters,
          (event.target as HTMLAudioElement).currentTime,
        ),
      );
    },
    [chapters],
  );

  return (
    <Card className="overflow-visible">
      <CardHeader>
        <div className="grid gap-6 md:grid-cols-[220px_1fr] md:items-center">
          <Image
            alt={`${mix.title} album art`}
            className="aspect-square rounded-lg object-cover shadow-sm"
            height={440}
            src={getAlbumArtUrl(mix)}
            width={440}
            priority
          />
          <div className="flex flex-col gap-3">
            <p className="font-mono text-muted-foreground text-xs uppercase tracking-[0.2em]">
              now playing
            </p>
            <CardTitle className="text-3xl tracking-tight md:text-4xl">
              {mix.title}
            </CardTitle>
            <CardDescription>
              <time dateTime={mix.publishDate}>
                {dateFormatter.format(new Date(mix.publishDate))}
              </time>
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <AudioPlayer
          autoPlay
          customAdditionalControls={[]}
          customVolumeControls={[]}
          listenInterval={1000}
          onListen={handlePlaybackPositionChange}
          onLoadedMetaData={seekToLinkedChapter}
          onSeeked={handlePlaybackPositionChange}
          ref={playerRef}
          showJumpControls={false}
          src={mix.audioUrl}
        />
        {youtubeEmbedUrl ? (
          <section className="flex flex-col gap-3">
            <div className="aspect-video overflow-hidden rounded-xl border bg-card shadow-sm">
              <iframe
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
                className="size-full"
                loading="lazy"
                referrerPolicy="strict-origin-when-cross-origin"
                src={youtubeEmbedUrl}
                title={`${mix.title} YouTube video`}
              />
            </div>
          </section>
        ) : null}
        <section>
          <p className="max-w-3xl text-muted-foreground leading-relaxed">
            {mix.description}
          </p>
        </section>
        <Separator />
        {chapters.length > 0 ? (
          <section className="flex flex-col gap-3">
            <div>
              <h2 className="font-medium">Tracks</h2>
            </div>
            <ol className="flex max-h-96 flex-col gap-2 overflow-y-auto pr-1">
              {chapters.map((chapter, index) => {
                const isActive = index === activeChapterIndex;

                return (
                  <li key={`${chapter.startTime}-${chapter.title}`}>
                    <a
                      aria-current={isActive ? "true" : undefined}
                      className={cn(
                        buttonVariants({ variant: "ghost" }),
                        "h-auto w-full justify-start whitespace-normal px-3 py-2 text-left",
                        isActive &&
                          "bg-primary/10 text-primary hover:bg-primary/15",
                      )}
                      href={getChapterHash(chapter.startTime)}
                      onClick={(event) => {
                        if (
                          event.button !== 0 ||
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        ) {
                          return;
                        }

                        event.preventDefault();
                        const hash = getChapterHash(chapter.startTime);
                        if (window.location.hash !== hash) {
                          window.history.pushState(null, "", hash);
                        }
                        seekToChapter(chapter.startTime, true);
                      }}
                    >
                      <span className="grid w-full grid-cols-[4.5rem_1fr] items-start gap-3">
                        <span className="font-mono text-muted-foreground text-xs leading-6 tabular-nums">
                          {formatChapterTime(chapter.startTime)}
                        </span>
                        <span className="min-w-0 break-words leading-6">
                          <ChapterTitle title={chapter.title} />
                          {chapter.explicit === true ? (
                            <>
                              <Badge
                                aria-hidden="true"
                                className="ml-2 size-4 rounded-sm p-0 align-middle"
                                title="Explicit"
                                variant="secondary"
                              >
                                E
                              </Badge>
                              <span className="sr-only"> Explicit</span>
                            </>
                          ) : null}
                        </span>
                      </span>
                    </a>
                  </li>
                );
              })}
            </ol>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}
