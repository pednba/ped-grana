package com.pedconsultoria.grana

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginTest {
    private val base = "https://grana.exemplo.com:8443"

    @Test
    fun mesmaOrigem() {
        assertTrue(Origin.same("https://grana.exemplo.com:8443/api/x?y=1", base))
        assertTrue(Origin.same("HTTPS://Grana.Exemplo.com:8443/", base))
        assertEquals("https://a.b:443", Origin.of("https://a.b/c"))
    }

    @Test
    fun outraOrigem() {
        assertFalse(Origin.same("https://grana.exemplo.com/", base)) // outra porta
        assertFalse(Origin.same("http://grana.exemplo.com:8443/", base)) // sem TLS
        assertFalse(Origin.same("https://grana.exemplo.com.evil.com:8443/", base))
        assertFalse(Origin.same("https://evil.com:8443/@grana.exemplo.com", base))
        assertFalse(Origin.same("javascript:alert(1)", base))
        assertFalse(Origin.same("intent://x#Intent;end", base))
        assertFalse(Origin.same(null, base))
    }

    @Test
    fun pareamento() {
        assertTrue(Pairing.valid("01JEZ0000000000000000000A1", "a".repeat(43)))
        assertFalse(Pairing.valid("nao-e-ulid", "a".repeat(43)))
        assertFalse(Pairing.valid("01JEZ0000000000000000000A1", "curto"))
        assertFalse(Pairing.valid("01JEZ0000000000000000000A1", "a".repeat(40) + "\"><"))
    }
}
