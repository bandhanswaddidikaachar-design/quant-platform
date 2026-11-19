-- QuantOS v3.0 — Isolated Per-Module PostgreSQL Databases
-- Every domain module owns its isolated database schema from Day 1.
-- Note: quant-workplace is intentionally zero-DB (thin federated shell).

SELECT 'CREATE DATABASE quant_identity' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_identity')\gexec
SELECT 'CREATE DATABASE quant_pay' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_pay')\gexec
SELECT 'CREATE DATABASE quant_router' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_router')\gexec
SELECT 'CREATE DATABASE quant_memory' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_memory')\gexec
SELECT 'CREATE DATABASE quant_shield' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_shield')\gexec
SELECT 'CREATE DATABASE quant_cloud' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_cloud')\gexec
SELECT 'CREATE DATABASE quant_mail' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_mail')\gexec
SELECT 'CREATE DATABASE quant_drive' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_drive')\gexec
SELECT 'CREATE DATABASE quant_calendar' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_calendar')\gexec
SELECT 'CREATE DATABASE quant_contacts' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_contacts')\gexec
SELECT 'CREATE DATABASE quant_git' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_git')\gexec
SELECT 'CREATE DATABASE quant_store' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_store')\gexec
SELECT 'CREATE DATABASE quant_ai' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_ai')\gexec
SELECT 'CREATE DATABASE quant_chat' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_chat')\gexec
SELECT 'CREATE DATABASE quant_maps' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_maps')\gexec
SELECT 'CREATE DATABASE quant_studio' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_studio')\gexec
SELECT 'CREATE DATABASE quant_pds' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_pds')\gexec
SELECT 'CREATE DATABASE quant_wave' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_wave')\gexec
SELECT 'CREATE DATABASE quant_gram' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_gram')\gexec
SELECT 'CREATE DATABASE quant_tube' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_tube')\gexec
SELECT 'CREATE DATABASE quant_max' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_max')\gexec
SELECT 'CREATE DATABASE quant_ads' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'quant_ads')\gexec

\connect quant_memory
CREATE EXTENSION IF NOT EXISTS vector;

\connect quant_ai
CREATE EXTENSION IF NOT EXISTS vector;
