import type { VideoForExportHash } from "@cvm/core/services/db-export-hash-videos.server";
import {
  computeVideoExportHash,
  exportClipMockupsOf,
  exportFilename,
  toExportClips,
} from "./export-hash";

export const storedVideoExportHash = (
  video: Pick<
    VideoForExportHash,
    "lineageId" | "format" | "clips" | "clipMockups"
  >,
  roots: readonly string[]
): string | null =>
  computeVideoExportHash({
    clips: toExportClips(video.clips),
    format: video.format,
    storageRoots: roots,
    clipMockups: exportClipMockupsOf(
      video.lineageId,
      video.clips,
      video.clipMockups
    ),
  });

export const storedVideoExportNames = (
  video: VideoForExportHash,
  roots: readonly string[]
): string[] => {
  const hash = storedVideoExportHash(video, roots);
  return [
    `${video.id}.mp4`,
    ...(hash ? [exportFilename(video.courseId ?? video.id, hash)] : []),
  ];
};
