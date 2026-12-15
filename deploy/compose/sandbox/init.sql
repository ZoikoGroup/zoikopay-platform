\set ON_ERROR_STOP on
-- Invoke through the container's shell; bind mounts need no executable bit on Windows/macOS.
\! /bin/sh /sandbox-init.sh
\if :SHELL_ERROR
SELECT 1/0; -- Abort PostgreSQL initialization if the bootstrap failed.
\endif
