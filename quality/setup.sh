#!/usr/bin/env bash
# bash setup.sh [--tables | --views [<view> ...]]: the tables (schemas updated in place), then the views (journal-install.mjs --views).
# --tables touches no view; --views no table, and for a deployment that names itself (RT_DEPLOYMENT) only on a dataset with no row lacking repo.
# A schema file's REQUIRED made NULLABLE is RELAXED for good; `bq update` appends a new column at the table's END.
# Partitioning and clustering cannot be added later: a table's line is right before it is first created.
# --tables goes before a second deployment's first write; `journal-check.mjs --repos` reads it back.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
config="$here/../lib/config.mjs"
P=$(node "$config" project)
D=$(node "$config" dataset)

views_only=0
tables_only=0
only=()
if [ "${1:-}" = "--views" ]; then
  views_only=1
  shift
  only=("$@")
elif [ "${1:-}" = "--tables" ] && [ $# -eq 1 ]; then
  tables_only=1
elif [ $# -gt 0 ]; then
  echo "FAIL  unknown argument: $* (bash rational-trains/quality/setup.sh [--tables | --views [<view> ...]])"
  exit 2
fi
# ${only[@]+...}: an empty array is "unbound" to set -u before bash 4.4.
for name in ${only[@]+"${only[@]}"}; do
  [ -f "$here/views/$name.sql" ] || { echo "FAIL  no view $name in rational-trains/quality/views/: nothing created"; exit 2; }
done

deployment=""
if [ "$tables_only" = 0 ]; then
  deployment=$(CONFIG_MJS="$config" node --input-type=module -e 'const { config } = await import(process.env.CONFIG_MJS); process.stdout.write(config().deployment ?? "")')
fi

bq --project_id=$P show --format=none "$P:$D" >/dev/null || { echo "FAIL  dataset $P:$D is not there (or not visible to this account)"; exit 1; }

# The views file a row with no repo under this checkout's repository, so a named deployment makes them only where none is: rt#201
if [ -n "$deployment" ]; then
  counts=""
  for schema in "$here"/schema/*.json; do
    t=${schema##*/}
    t=${t%.json}
    counts="$counts${counts:+ UNION ALL }SELECT '$t' AS t, COUNT(*) AS n FROM \`$P.$D.$t\` WHERE repo IS NULL"
  done
  held=$(bq --project_id=$P query --quiet --use_legacy_sql=false --location=EU --format=csv <<< "SELECT CONCAT('held:', IFNULL(STRING_AGG(t, ' '), '')) FROM ($counts) WHERE n > 0") || held=""
  answer='held:([a-z0-9_ ]*)'
  if [[ $held =~ $answer ]] && [ -z "${BASH_REMATCH[1]}" ]; then
    echo "OK    no row of $P:$D lacks repo: its views are this deployment's (RT_DEPLOYMENT=$deployment)"
  else
    if [[ $held =~ $answer ]]; then why="holds rows with no repo (in ${BASH_REMATCH[1]})"; else why="could not be counted for rows with no repo (bash rational-trains/quality/setup.sh --tables makes every table first)"; fi
    version=$(node "$here/../lib/version.mjs" 2>/dev/null || echo "this checkout's")
    echo "FAIL  this deployment names itself (RT_DEPLOYMENT=$deployment), and $P:$D $why: the views file the first deployment's rows, which carry no repo, under this checkout's repository, so only the first deployment makes them there: the checkout with RT_DEPLOYMENT unset, once its copy of rational-trains is at $version or later (bash rational-trains/quality/setup.sh --tables is anyone's): nothing created"
    # #2210: the way out of rows with no repo, which was found only by reading the code (#941).
    if [[ $held =~ $answer ]]; then
      echo "      the way out: give those rows their repo with the legacy repo backfill, run from the first deployment, whose rows they are (its checkout, RT_DEPLOYMENT unset):"
      echo "      node rational-trains/quality/journal-install.mjs --tables"
      echo "      then run bash rational-trains/quality/setup.sh --views here again"
    fi
    exit 2
  fi
fi

# table <name> <partition column> <clustering columns> <description>
table() {
  if [ "$views_only" = 1 ]; then return 0; fi
  local name=$1 schema="$here/schema/$1.json"
  if bq --project_id=$P show --format=none "$P:$D.$name" >/dev/null 2>&1; then
    bq --project_id=$P update --quiet --schema "$schema" "$P:$D.$name" >/dev/null
    echo "OK    table $name (schema up to date)"
  else
    bq --project_id=$P mk --quiet --table \
      --time_partitioning_type=DAY --time_partitioning_field="$2" \
      --clustering_fields="$3" --description "$4" \
      "$P:$D.$name" "$schema" >/dev/null
    echo "OK    table $name created"
  fi
}

table test_runs started_at branch,verdict "One row per write about a cloud test run (#486). Append-only; read test_runs_latest."
table test_files started_at run_id,path "One row per test file per cloud run (#486). Append-only; read test_files_latest."
table coverage_dirs started_at run_id,dir "Coverage per source directory per cloud run (#487). Append-only; read coverage_dirs_latest."
table review_runs recorded_at pr,reviewer "One row per write about a car's review (#488). Append-only; read review_runs_latest."
table findings recorded_at pr,reviewer "One row per write about a review finding, as the car report posts it (#488). Append-only; read findings_latest."
table finding_status recorded_at pr,finding_key "A finding's status, one row per key per car report post, set only by a verdict naming its verifier and head (#1584). Append-only; read finding_status_latest."
table review_rounds recorded_at pr,round "A car's review rounds, one row per round per car report post, the round whole in body (#1593). Append-only; read review_rounds_latest, bounded by the newest write's rounds."
table cars recorded_at pr "One row per write about a car's PR (#488). Append-only; read cars_latest."
table car_events ts pr,stage "Each car's ride, one row per event (#488). Append-only; read car_events_latest."
table car_costs recorded_at pr "Each car's price at commercial rates and its human equivalent (#564). Append-only; read car_costs_latest."
table turn_usage recorded_at car_issue,execution "A developer turn's usage on another executor, one row per write about a turn, whatever it ended in and with no PR needed (#1752). Append-only; read turn_usage_latest, one row per turn."
table locked_tests recorded_at car_issue,revision "A bug-fix car's locked test, one row per file of each answer its author gave, none and kept included (#1740). Append-only; read locked_tests_latest, the car's highest revision in force."
table gemini_runs finished_at pr,execution "Every cloud Gemini review, one row per write about an execution (#559). Append-only; read gemini_runs_latest."
table sweep_runs started_at branch,verdict "One row per mobile sweep in Cloud Build (#612). Append-only; read sweep_runs_latest."
table e2e_runs started_at branch,verdict "One row per run of the end-to-end flows in Cloud Build (#667). Append-only; read e2e_runs_latest."
table static_findings started_at tool,rule "Static analysis per cloud run: one row per tool, per rule and per metric (#670). Append-only; read static_findings_latest."
table trains recorded_at train_issue,state "Each train's state as its writers moved it, one row per write (#945). Append-only; read trains_latest (the furthest state reached)."
table train_events recorded_at train_issue,stage "A train's moments that are not states: leases, ingested boxes (#945). Append-only; read train_events_latest."
table manual_steps recorded_at train_issue,status "A train's manual steps, one row per write about a step (#945). Append-only; read manual_steps_latest."
table gate_runs recorded_at train_issue,verdict "Every run of the gate before a car, and of its --check, one row per run (#946). Append-only; read gate_runs_latest. Records decisions, never makes them."
table usage_reads recorded_at source,usage_from "Every read of the usage windows that asked the endpoint, one row per read, both windows (#1041). Append-only; read usage_reads_latest. Records the readings, never decides from them."
table car_diffs recorded_at pr,path "A merged PR's diff, one row per file: path, status, lines added and deleted (#1084). Append-only, no class stored; read car_diffs_latest."
table car_proofs recorded_at pr,head "The evidence a car works, one row per stored file of a car's commit: a screenshot, a recording or a PDF, its link and sha256 (#1507). Append-only, one writer (ci/car-proof.mjs); read car_proofs_latest."
table car_commits recorded_at pr,sha "A merged PR's commits, one row per commit and one per file of each (#1084). Append-only; read car_commits_latest."
table main_commits recorded_at sha,path "main's first-parent commits, one row per commit and one per file of each against its first parent (#1085). Append-only, no class stored; read main_commits_latest."
table probe_runs recorded_at target,ok "The availability probe, one row per target per run (#1759). Append-only; read probe_runs_latest."
table inbox_ledger recorded_at file "The station's inbox ledger, one row per result file it took, shadowed or rejected (#1851). Append-only; a file it holds is passed over."
table train_inputs said_at train_issue,input "What a person writes that the signal reads (go boxes, Weekly window, Blocks lines, each car's settings lines), one row per value a tick saw change (#1858). Append-only; the newest said_at per train and input is the input now."
table benchmark_runs recorded_at set_name,arm,run_id "The benchmark's scored tasks, one row per write about a task, run and arm (#799). Append-only; read v_benchmark. No delivery view reads it."
table settings_snapshots recorded_at digest,key "The settings a process ran with, one row per key per digest, written when the digest changes (#938). Append-only; a secret is set or unset, never its value. No delivery view reads it."
table journal_identity recorded_at key "Facts about the journal itself, one row per write of a key; legacy_repo's oldest row is its value: whose rows carry no repo (#941); collected:main_commits' newest per repository, the last completed collection (#1071). No delivery view reads it."
table deployment_health recorded_at deployment,verdict "The health check after each activation, one row per check: passed, unknown or failed (#948). Append-only. No delivery view reads it."
table owner_messages recorded_at train_issue,message_id "An owner's message to a train's conductor through the inbox, one row when the station rang its doorbell and one at its read receipt (#1939). Append-only, one writer (the station); read owner_messages_latest, one row per message, read or not."
table finding_actions recorded_at finding_id,action "The owner's close and reopen of a health finding from the Factory Center, and the station's retirement of a close once the finding recovered, one row per action (#2207). Append-only, one writer (the station); closed-findings.json in the state folder is their projection, rebuilt from these rows. No delivery view reads it."
table notifications recorded_at train_issue,kind "Every notice the system gives the owner, written before its push (#1272): the notice's own row, and its push's outcome as a second row where a channel is set. Append-only; the newest row per notification_id is its state. No delivery view reads it."
table policy_moments recorded_at moment "A deployment's rulings that the scorecard and the reliability readings are judged by, one row per write of a moment (#1986). Append-only; read policy_moments_latest, the newest per repository and moment."
table read_refusals recorded_at source,part "A part of a report not read on a SQLite journal, once a day per deployment, source and part: refused by this host's SQLite (#2111) or past its budget (#2112). Append-only. No delivery view reads it."
# #1986: the first deployment's rulings, written once where its journal predates them, as journal-install.mjs --tables does
if [ "$views_only" = 0 ]; then node "$here/policy-moments.mjs" --seed || exit 1; fi

if [ "$tables_only" = 1 ]; then exit 0; fi

# The token of the account bq runs as here, the operator's, never RT_GCP_ACCOUNT's: #523
token=$(gcloud auth print-access-token) || token=""
[ -n "$token" ] || { echo "FAIL  gcloud gave no access token for the account bq runs as here: no view made (gcloud auth login, then bash rational-trains/quality/setup.sh --views)"; exit 1; }
# Each view owned by the version that made it, never replaced from an older copy's checkout: #932
RT_JOURNAL_TOKEN=$token exec node "$here/journal-install.mjs" --views ${only[@]+"${only[@]}"}
