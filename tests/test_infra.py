"""What the templates in infra/ must agree on with the job and with the project's rules."""

import re
from pathlib import Path

import pytest
from rehearse_azure import LIMITS

from nem_insights import job

INFRA = Path(__file__).parent.parent / "infra"
MAIN = (INFRA / "main.bicep").read_text()


def value(pattern: str) -> str:
    (found,) = re.findall(pattern, MAIN)
    return found


def test_a_run_is_over_before_the_next_one_starts():
    assert value(r"param schedule string = '(\S+) ") == "3-58/5"
    timeout = int(value(r"replicaTimeout: (\d+)"))
    assert job.LOADING_SECONDS + 60 <= timeout < 300


def test_the_alert_looks_for_the_words_the_job_logs():
    assert value(r'Log contains "([^"]+)"') == job.PUBLISHED


def test_the_rehearsal_has_the_limits_of_the_real_job():
    cpu, memory = value(r"cpu: json\('([\d.]+)'\), memory: '([\d.]+)Gi'")
    assert ["--cpus", cpu, "--memory", f"{float(memory) * 1024:.0f}m"] == LIMITS


@pytest.mark.parametrize("name", ["setup", "main"])
def test_everything_is_in_australia_east(name):
    template = (INFRA / f"{name}.bicep").read_text()
    assert "var location = 'australiaeast'\n" in template
    places = set(re.findall(r"\blocation: (\S+)", template))
    # An action group has no region to choose. It holds only the address for alerts.
    assert places <= ({"location", "'global'"} if name == "setup" else {"location"})


def test_the_storage_account_takes_no_keys_and_has_no_public_containers():
    for rule in ("allowSharedKeyAccess", "allowBlobPublicAccess"):
        assert value(rf"{rule}: (\w+)") == "false"
