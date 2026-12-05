fn main() {
    let path = std::env::args().nth(1).unwrap();
    let doc = lopdf::Document::load(&path).unwrap();
    let pages: Vec<u32> = doc.get_pages().keys().cloned().collect();
    println!("pages: {:?}", pages);
    for p in pages.iter().take(2) {
        match doc.extract_text(&[*p]) {
            Ok(text) => println!("page {} ok, len={} head={:?}", p, text.chars().count(), text.chars().take(80).collect::<String>()),
            Err(err) => println!("page {} err: {:?}", p, err),
        }
    }
}
