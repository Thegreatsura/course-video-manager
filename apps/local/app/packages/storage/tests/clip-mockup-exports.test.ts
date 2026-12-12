import fs from "node:fs";
import path from "node:path";
import { NodeContext } from "@effect/platform-node";
import { fromPartial } from "@total-typescript/shoehorn";
import { ConfigProvider, Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { CoursePublishReadService } from "@/services/course-publish-reads";
import { ClipMockupOperationsService } from "@/services/db-clip-mockup-operations.server";
import { CommitOperationsService } from "@/services/db-commit-operations.server";
import { CourseOperationsService } from "@/services/db-course-operations.server";
import { VideoOperationsService } from "@/services/db-video-operations.server";
import { DrizzleService } from "@/services/drizzle-service.server";
import { courseBucketId } from "../buckets";
import { loadStorageOwnership } from "../scan";
import { purgeExportedVideos } from "../purge";
import {
  bytes,
  d,
  db,
  e,
  exportNameOf,
  put,
  roots,
  seedCourse,
  seedVideo,
  testDb,
} from "./originals-test-harness";

const exportPathOf = (videoId: string) => {
  const drizzle = Layer.succeed(DrizzleService, fromPartial(testDb));
  const operations = Layer.mergeAll(
    VideoOperationsService.Default.pipe(
      Layer.provide(CourseOperationsService.Default)
    ),
    ClipMockupOperationsService.Default,
    CommitOperationsService.Default
  ).pipe(Layer.provide(drizzle));
  return Effect.runPromise(
    Effect.gen(function* () {
      const reads = yield* CoursePublishReadService;
      const exportPath = yield* reads.resolveExportPath(videoId);
      if (!exportPath) throw new Error(`no Export address for ${videoId}`);
      return `finished-videos/${path.basename(exportPath)}`;
    }).pipe(
      Effect.provide(
        CoursePublishReadService.Default.pipe(
          Layer.provide(operations),
          Layer.provideMerge(NodeContext.layer)
        )
      ),
      Effect.withConfigProvider(
        ConfigProvider.fromMap(new Map([["STORAGE_ROOTS", roots.join(",")]]))
      )
    )
  );
};

const seedExportedVideo = async (opts: {
  footage: string[];
  audioPath?: string | null;
}) => {
  const { courseId, lessonId } = await seedCourse("Part Filmed");
  for (const take of opts.footage) put(d, take, bytes(100));
  const videoId = await seedVideo(lessonId, opts.footage);
  const clipsOnly = `finished-videos/${await exportNameOf(videoId)}`;
  const audioPath = opts.audioPath === undefined ? "line.wav" : opts.audioPath;
  const voiced = audioPath !== null;
  await testDb.insert(schema.clipMockups).values({
    videoId,
    line: "A planned line",
    imagePath: "frame.png",
    audioPath,
    durationSeconds: voiced ? 2 : null,
    voiceStatus: voiced ? "ready" : "pending",
    order: "b0",
  });
  const video = await testDb.query.videos.findFirst({
    where: (v, { eq }) => eq(v.id, videoId),
  });
  if (!video) throw new Error("no Video");
  const files = `clip-mockups/${video.lineageId}`;
  const frame = put(d, `${files}/frame.png`, "png");
  const voice = put(e, `${files}/line.wav`, "wav");
  const exported = await exportPathOf(videoId);
  put(d, exported, bytes(300));
  put(d, `${exported}.sha256`, "digest");
  return {
    bucketId: courseBucketId(courseId),
    clipsOnly,
    exported,
    frame,
    videoId,
    voice,
  };
};

const purge = (bucketId: string) =>
  Effect.runPromise(purgeExportedVideos({ db: db(), roots, bucketId }));

const isOnDisk = (relative: string) => fs.existsSync(path.join(d, relative));

describe("the Exported Video of a Video holding Clip Mockups", () => {
  it.each([
    ["part filmed", ["raw-footage/take.mkv"]],
    ["not filmed yet", []],
  ])("belongs to its Course and can be Purged: %s", async (_state, footage) => {
    const seeded = await seedExportedVideo({ footage });

    const ownership = await Effect.runPromise(
      loadStorageOwnership(db(), roots)
    );
    expect(ownership.exports.get(path.basename(seeded.exported))).toBe(
      seeded.bucketId
    );
    expect(ownership.exports.has(path.basename(seeded.clipsOnly))).toBe(false);

    expect(await purge(seeded.bucketId)).toMatchObject({
      videos: 1,
      skipped: [],
    });
    expect(isOnDisk(seeded.exported)).toBe(false);
    expect(fs.existsSync(seeded.frame)).toBe(true);
    expect(fs.existsSync(seeded.voice)).toBe(true);
  });

  it.each(["frame", "voice"] as const)(
    "is kept by a Purge when a Clip Mockup's %s is gone: it could not be exported again",
    async (file) => {
      const seeded = await seedExportedVideo({
        footage: ["raw-footage/take.mkv"],
      });
      fs.rmSync(seeded[file]);

      const { videos, skipped } = await purge(seeded.bucketId);
      expect(videos).toBe(0);
      expect(skipped.map((video) => video.videoId)).toEqual([seeded.videoId]);
      expect(skipped[0]?.reason).toContain(`Clip Mockup 1's ${file}`);
      expect(isOnDisk(seeded.exported)).toBe(true);
    }
  );

  it("is kept by a Purge while a Clip Mockup has no voice", async () => {
    const seeded = await seedExportedVideo({
      footage: ["raw-footage/take.mkv"],
      audioPath: null,
    });

    expect(await purge(seeded.bucketId)).toMatchObject({
      videos: 0,
      skipped: [{ reason: "Clip Mockup 1: no voice yet" }],
    });
    expect(isOnDisk(seeded.exported)).toBe(true);
  });
});
