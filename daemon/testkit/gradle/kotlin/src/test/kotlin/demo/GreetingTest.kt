package demo

import java.net.URI
import kotlin.test.Test
import kotlin.test.assertEquals

class GreetingTest {
    @Test fun helloWorks() = assertEquals("안녕, a", hello("a"))

    @Test fun webServerAnswers() {
        val server = serve()
        try { assertEquals("안녕, web", URI("http://localhost:${server.address.port}/").toURL().readText()) } finally { server.stop(0) }
    }
}
