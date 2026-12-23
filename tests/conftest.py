import httpx
import pytest
from fake_nemweb import FakeNemWeb

from nem_insights.nemweb import NemWebClient


@pytest.fixture
def nemweb() -> FakeNemWeb:
    return FakeNemWeb()


@pytest.fixture
def client(nemweb: FakeNemWeb):
    with NemWebClient(
        httpx.MockTransport(nemweb.handler), attempts=3, max_wait=0, request_gap=0
    ) as client:
        yield client
