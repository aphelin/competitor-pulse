-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "PollStatus" AS ENUM ('OK', 'INCOMPLETE', 'NOT_FOUND', 'ERROR', 'TIMEOUT');

-- CreateEnum
CREATE TYPE "SummaryStatus" AS ENUM ('INITIAL_SNAPSHOT', 'NO_CHANGE', 'PENDING', 'READY', 'CACHED', 'FLAPPING_SUPPRESSED', 'CAP_REACHED', 'FAILED', 'INVALID_OUTPUT', 'POLL_FAILED', 'INCOMPLETE_LISTING', 'DELISTED', 'RELISTED_UNCHANGED', 'NOT_FOUND');

-- CreateTable
CREATE TABLE "competitors" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMP(3),
    "next_poll_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_polled_at" TIMESTAMP(3),
    "last_poll_status" "PollStatus",
    "consecutive_not_found" INTEGER NOT NULL DEFAULT 0,
    "consecutive_unchanged" INTEGER NOT NULL DEFAULT 0,
    "is_currently_delisted" BOOLEAN NOT NULL DEFAULT false,
    "last_valid_version_id" TEXT,

    CONSTRAINT "competitors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_versions" (
    "id" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tagline" TEXT NOT NULL,
    "price_display" TEXT NOT NULL,
    "price_canonical" JSONB NOT NULL,
    "description" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "poll_snapshots" (
    "id" TEXT NOT NULL,
    "competitor_id" TEXT NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "poll_status" "PollStatus" NOT NULL,
    "version_id" TEXT,
    "previous_version_id" TEXT,
    "partial_payload" JSONB,
    "changed" BOOLEAN NOT NULL DEFAULT false,
    "change_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "summary" TEXT,
    "summary_status" "SummaryStatus" NOT NULL,
    "summary_reason" TEXT,
    "error_message" TEXT,
    "http_status" INTEGER,
    "latency_ms" INTEGER,

    CONSTRAINT "poll_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "summary_cache" (
    "id" TEXT NOT NULL,
    "from_hash" TEXT NOT NULL,
    "to_hash" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "summary_cache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_llm_usage" (
    "usage_date" TEXT NOT NULL,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "daily_cap" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "daily_llm_usage_pkey" PRIMARY KEY ("usage_date")
);

-- CreateIndex
CREATE INDEX "competitors_deleted_at_next_poll_at_idx" ON "competitors"("deleted_at", "next_poll_at");

-- CreateIndex
CREATE UNIQUE INDEX "listing_versions_content_hash_key" ON "listing_versions"("content_hash");

-- CreateIndex
CREATE INDEX "poll_snapshots_competitor_id_fetched_at_idx" ON "poll_snapshots"("competitor_id", "fetched_at" DESC);

-- CreateIndex
CREATE INDEX "poll_snapshots_competitor_id_changed_fetched_at_idx" ON "poll_snapshots"("competitor_id", "changed", "fetched_at" DESC);

-- CreateIndex
CREATE INDEX "poll_snapshots_summary_status_fetched_at_idx" ON "poll_snapshots"("summary_status", "fetched_at");

-- CreateIndex
CREATE UNIQUE INDEX "summary_cache_from_hash_to_hash_key" ON "summary_cache"("from_hash", "to_hash");

-- AddForeignKey
ALTER TABLE "competitors" ADD CONSTRAINT "competitors_last_valid_version_id_fkey" FOREIGN KEY ("last_valid_version_id") REFERENCES "listing_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "poll_snapshots" ADD CONSTRAINT "poll_snapshots_competitor_id_fkey" FOREIGN KEY ("competitor_id") REFERENCES "competitors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "poll_snapshots" ADD CONSTRAINT "poll_snapshots_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "listing_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "poll_snapshots" ADD CONSTRAINT "poll_snapshots_previous_version_id_fkey" FOREIGN KEY ("previous_version_id") REFERENCES "listing_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

