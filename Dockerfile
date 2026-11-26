FROM rust:1.95-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo test --locked && cargo build --release --locked

FROM debian:bookworm-slim
COPY --from=build /build/target/release/soniox-bridge /usr/local/bin/soniox-bridge
USER 65532:65532
EXPOSE 18765
ENTRYPOINT ["/usr/local/bin/soniox-bridge"]
