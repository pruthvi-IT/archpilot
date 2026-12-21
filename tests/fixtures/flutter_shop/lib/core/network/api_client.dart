import 'package:http/http.dart' as http;

class ApiClient {
  final http.Client client;
  const ApiClient(this.client);
  Future<http.Response> get(Uri uri) => client.get(uri);
}
