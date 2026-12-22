use crate::protocol::{decode_signal, decode_spawn, kind, Protocol, HEADER_SIZE, VERSION};

fn frame(payload: &[u8]) -> Vec<u8> {
    let mut frame = vec![0; HEADER_SIZE];
    frame[..4].copy_from_slice(b"GWPT");
    frame[4..6].copy_from_slice(&VERSION.to_le_bytes());
    frame[6..8].copy_from_slice(&3u16.to_le_bytes());
    frame[8..12].copy_from_slice(&1u32.to_le_bytes());
    frame[16..20].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    frame.extend_from_slice(payload);
    frame
}

#[test]
fn framing_accepts_every_split_and_rejects_repeated_sequence() {
    let bytes = frame(b"hello");
    for split in 1..bytes.len() {
        let mut protocol = Protocol::new();
        protocol.append(&bytes[..split]);
        assert!(protocol.next_frame().unwrap().is_none());
        protocol.append(&bytes[split..]);
        assert_eq!(protocol.next_frame().unwrap().unwrap().payload, b"hello");
        protocol.append(&bytes);
        assert!(protocol.next_frame().is_err());
    }
}

#[test]
fn oversized_write_fails_from_header_alone() {
    let mut bytes = frame(b"");
    bytes[16..20].copy_from_slice(&65537u32.to_le_bytes());
    for command in [kind::WRITE, kind::APP_WRITE] {
        bytes[6..8].copy_from_slice(&command.to_le_bytes());
        let mut protocol = Protocol::new();
        protocol.append(&bytes);
        assert!(protocol.next_frame().is_err());
    }
}

#[test]
fn invalid_signal_target_and_trailing_data_fail() {
    for target in ["typo", ""] {
        let mut e = minicbor::Encoder::new(Vec::new());
        e.map(2)
            .unwrap()
            .str("signal")
            .unwrap()
            .str("SIGTERM")
            .unwrap()
            .str("target")
            .unwrap()
            .str(target)
            .unwrap();
        assert!(decode_signal(&e.into_writer()).is_err());
    }
    let mut e = minicbor::Encoder::new(Vec::new());
    e.map(2)
        .unwrap()
        .str("signal")
        .unwrap()
        .str("SIGTERM")
        .unwrap()
        .str("target")
        .unwrap()
        .str("child")
        .unwrap()
        .null()
        .unwrap();
    assert!(decode_signal(&e.into_writer()).is_err());
}

#[test]
fn malformed_spawn_is_rejected() {
    assert!(decode_spawn(&[]).is_err());
    assert!(decode_spawn(&[0xa0]).is_err());
}

fn local_host() -> crate::Host {
    let mut host = crate::Host::new();
    let pair = crate::pty::open(Default::default()).unwrap();
    host.session.adopt(pair.master).unwrap();
    host.local = Some(crate::local::Local::new(pair.slave).unwrap());
    host
}

#[test]
fn flush_waits_for_output_capacity() {
    let mut host = local_host();
    let chunk = vec![0; crate::protocol::RAW_LIMIT];
    while host.protocol.can_read_pty() {
        host.protocol.output(&chunk).unwrap();
    }
    host.command(crate::protocol::Frame {
        kind: kind::FLUSH,
        sequence: 7,
        payload: vec![],
    })
    .unwrap();
    assert_eq!(host.flushes, [7]);

    host.protocol = Protocol::new();
    host.drain_output().unwrap();
    assert!(host.flushes.is_empty());
    assert!(host.protocol.has_output());
}

fn assert_error(host: &mut crate::Host, code: &str) {
    let output = host.protocol.take_output();
    assert_eq!(&output[6..8], &kind::ERROR.to_le_bytes());
    let mut response = minicbor::Decoder::new(&output[HEADER_SIZE..]);
    response.map().unwrap();
    assert_eq!(response.str().unwrap(), "code");
    assert_eq!(response.str().unwrap(), code);
}

#[test]
fn malformed_raw_mode_does_not_terminate_the_host() {
    let mut host = local_host();
    let closed = host
        .command(crate::protocol::Frame {
            kind: kind::SET_RAW,
            sequence: 1,
            payload: vec![0xff],
        })
        .unwrap();
    assert!(!closed);
    assert_error(&mut host, "GW_PROTOCOL");
}

#[test]
fn full_flush_queue_reports_backpressure() {
    let mut host = local_host();
    host.flushes = (1..=1024).collect();
    let closed = host
        .command(crate::protocol::Frame {
            kind: kind::FLUSH,
            sequence: 1025,
            payload: vec![],
        })
        .unwrap();
    assert!(!closed);
    assert_error(&mut host, "GW_BACKPRESSURE");
}
