-- Rollback for 20261209170000_brand_growth.sql. Drops the plan, benchmarks,
-- their readings and the targets. Nothing else refers to these tables.
begin;
drop table if exists public.brand_growth_targets;
drop table if exists public.brand_benchmark_snapshots;
drop table if exists public.brand_benchmarks;
drop table if exists public.brand_content_plan;
commit;
