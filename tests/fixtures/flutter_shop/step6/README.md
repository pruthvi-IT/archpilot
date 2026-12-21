# Step 6 overlay

Copy this directory's `lib/` over a temporary copy of `flutter_shop/lib/` to create the intentionally violating revision. Do not add a second `pubspec.yaml`: Step 5's baseline package must run independently, and it ignores Dart files outside its recognized source folders. The Step 6 snapshot tests create both revisions and apply this overlay to the second one, without changing the committed fixture during tests.

`checkout_page.dart` bypasses its domain, imports a concrete repository and infrastructure, and forms a cross-feature cycle with `checkout_bridge.dart`. Their repeated quantity calculations are advisory evidence. `cart_summary.dart` uses the domain entry point without bypassing it. The shared catalog `Product` type is an intentional, narrowly allowed cross-feature dependency in the Step 6 test policy.
