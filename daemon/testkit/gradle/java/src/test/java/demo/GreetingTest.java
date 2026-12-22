package demo;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class GreetingTest {
    @Test void hello() { assertEquals("안녕, a", Greeting.hello("a")); }

    /** Mockito는 자기 JVM에 붙느라 사용자의 임시 폴더에 유닉스 소켓을 만든다. */
    @Test void mock() {
        Runnable r = org.mockito.Mockito.mock(Runnable.class);
        r.run();
        org.mockito.Mockito.verify(r).run();
    }

    @ParameterizedTest @ValueSource(strings = {"localhost", "127.0.0.1", "[::1]"})
    void webServer(String host) throws Exception {
        var server = Greeting.serve();
        try {
            var uri = URI.create("http://" + host + ":" + server.getAddress().getPort() + "/");
            var r = HttpClient.newHttpClient().send(HttpRequest.newBuilder(uri).build(), HttpResponse.BodyHandlers.ofString());
            assertEquals("안녕, web", r.body());
        } finally { server.stop(0); }
    }
}
